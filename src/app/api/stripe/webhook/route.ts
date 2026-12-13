import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getStripe,
  planForPrice,
  isHandledEvent,
  entitlementForStatus,
  isPastDueWithinGrace,
} from "@/lib/billing/stripe";
import { env } from "@/lib/env";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum webhook body size in bytes. Stripe webhooks are typically 2–10 KB. */
const MAX_BODY_BYTES = 65_536; // 64 KB

// ---------------------------------------------------------------------------
// Streaming body reader
// ---------------------------------------------------------------------------

/**
 * Read the request body with a strict byte limit enforced at the stream level.
 * This prevents buffering an arbitrarily large body before checking its size.
 *
 * Returns the body as a string, or null if the limit was exceeded.
 */
async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const body = request.body;
  if (!body) return "";

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        // Cancel the remaining stream and reject
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  // Decode the concatenated chunks to a string
  const decoder = new TextDecoder();
  if (chunks.length === 1) return decoder.decode(chunks[0]);
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(merged);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Atomically claim an event for processing.
 * Returns the lease token (UUID string) if claimed, or null if the event
 * is already being processed or was already processed.
 *
 * The lease token acts as a fencing token: only the holder of the current
 * token can complete the event. This prevents an expired request from
 * overwriting a newer request's result after lease reclamation.
 */
async function claimEvent(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  eventType: string,
): Promise<string | null> {
  const { data, error } = await admin.rpc("webhook_claim_event", {
    p_event_id: eventId,
    p_event_type: eventType,
  });
  if (error) {
    console.error("[webhook] claim_event RPC failed", error);
    throw error;
  }
  // Returns a UUID string if claimed, null if not
  return typeof data === "string" ? data : null;
}

/**
 * Mark an event as processed or failed, fenced by lease token.
 *
 * Returns true if the token matched and the row was updated, false if the
 * token was stale (another request reclaimed the event after our lease
 * expired). The caller can use this to decide whether to log a warning.
 *
 * On RPC error, returns false and logs — the subscription update already
 * succeeded or failed, and the event will be cleaned up by retention or
 * reclaimed on retry.
 */
async function completeEvent(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  status: "processed" | "failed",
  leaseToken: string,
): Promise<boolean> {
  const { data, error } = await admin.rpc("webhook_complete_event", {
    p_event_id: eventId,
    p_status: status,
    p_lease_token: leaseToken,
  });
  if (error) {
    console.error("[webhook] complete_event RPC failed", error);
    return false;
  }
  if (data === false) {
    console.warn(
      `[webhook] stale lease token for event ${eventId} — ` +
      "another worker has reclaimed this event",
    );
  }
  return !!data;
}

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

/** Stripe is the source of truth for plans; this keeps `subscriptions` in sync. */
export async function POST(request: Request) {
  // ---- Body size guard ----
  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Request body too large" },
      { status: 413 },
    );
  }

  // ---- Signature header ----
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json(
      { error: "Missing signature" },
      { status: 400 },
    );
  }

  // ---- Read raw body with streaming byte limit ----
  // Enforces the size limit at the stream level so we never buffer an
  // arbitrarily large body. Content-Length was already checked above for
  // the fast-rejection path; this protects against missing or lying headers.
  const rawBody = await readBodyWithLimit(request, MAX_BODY_BYTES);
  if (rawBody === null) {
    return NextResponse.json(
      { error: "Request body too large" },
      { status: 413 },
    );
  }

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(
      rawBody,
      signature,
      env.stripeWebhookSecret(),
    );
  } catch {
    return NextResponse.json(
      { error: "Invalid signature" },
      { status: 400 },
    );
  }

  // ---- Event type allowlist ----
  // Acknowledge unknown event types with 200 so Stripe doesn't retry them,
  // but don't process them.
  if (!isHandledEvent(event.type)) {
    console.info(`[webhook] Unhandled event type: ${event.type}, acknowledging`);
    return NextResponse.json({ received: true });
  }

  // ---- Atomic idempotency ----
  const admin = createAdminClient();
  let leaseToken: string | null;
  try {
    leaseToken = await claimEvent(admin, event.id, event.type);
  } catch {
    // Database unreachable — fail closed. Stripe will retry.
    return NextResponse.json(
      { error: "Service temporarily unavailable" },
      { status: 503 },
    );
  }

  if (!leaseToken) {
    // Already processed or being processed by another delivery.
    return NextResponse.json({ received: true });
  }

  // ---- Process subscription event ----
  try {
    const sub = event.data.object as Stripe.Subscription;
    const item = sub.items.data[0];
    const customerId =
      typeof sub.customer === "string" ? sub.customer : sub.customer.id;

    // Map Stripe status to Verse entitlement using documented policy.
    let entitlement = event.type === "customer.subscription.deleted"
      ? entitlementForStatus("canceled")
      : entitlementForStatus(sub.status);

    const userId = sub.metadata?.user_id;

    // ---- Past-due grace period management ----
    // past_due_since is set only on the FIRST transition into past_due.
    // Repeated events while already past_due preserve the existing timestamp.
    // Recovery to any other status clears it.
    let pastDueSince: string | null = null;

    if (sub.status === "past_due" && event.type !== "customer.subscription.deleted") {
      // Read existing subscription to check if already past_due.
      // FAIL CLOSED: if the lookup fails, we cannot determine whether this is
      // a first transition or a repeated event. Deny paid access to prevent
      // indefinite grace from an unreliable database read.
      const existingQuery = userId
        ? admin.from("subscriptions").select("past_due_since, status").eq("owner_id", userId).maybeSingle()
        : admin.from("subscriptions").select("past_due_since, status").eq("stripe_customer_id", customerId).maybeSingle();

      const { data: existing, error: lookupError } = await existingQuery;

      if (lookupError) {
        // Database lookup failed — fail closed. We cannot safely determine
        // the grace-period start, so deny paid access. The subscription sync
        // below will still persist the status, and the next event can retry.
        console.error("[webhook] past_due lookup failed, failing closed", lookupError);
        entitlement = {
          ...entitlement,
          plan: "free",
          hasAccess: false,
        };
        // pastDueSince stays null — the upsert will NOT set a timestamp,
        // so the next event that succeeds will correctly establish it.
      } else if (existing?.status === "past_due" && existing.past_due_since) {
        // Already past_due — preserve the existing timestamp (do not reset)
        pastDueSince = existing.past_due_since;

        // Check whether the grace period has expired
        if (!isPastDueWithinGrace(pastDueSince)) {
          entitlement = {
            ...entitlement,
            plan: "free",
            hasAccess: false,
          };
        }
      } else {
        // First transition into past_due — set the anchor now.
        // The timestamp will be persisted in the upsert below. If the upsert
        // fails, the entire sync fails and returns 500 — Stripe retries,
        // so the timestamp is never set without being persisted.
        pastDueSince = new Date().toISOString();
        // First transition: within grace by definition.
      }
    }
    // For non-past_due statuses, past_due_since is null (cleared on recovery)

    // Determine the plan: use price-based lookup for statuses that keep access,
    // fall through to "free" for statuses that revoke it.
    const plan =
      entitlement.plan === "keep" ? planForPrice(item?.price.id) : entitlement.plan;

    const row = {
      plan,
      status: entitlement.status,
      stripe_customer_id: customerId,
      stripe_subscription_id: entitlement.clearSubscriptionId ? null : sub.id,
      current_period_end: item?.current_period_end
        ? new Date(item.current_period_end * 1000).toISOString()
        : null,
      cancel_at_period_end: sub.cancel_at_period_end,
      past_due_since: pastDueSince,
      updated_at: new Date().toISOString(),
    };

    const query = userId
      ? admin.from("subscriptions").upsert({ owner_id: userId, ...row })
      : admin.from("subscriptions").update(row).eq("stripe_customer_id", customerId);

    const { error } = await query;
    if (error) {
      console.error("[webhook] subscription sync failed", error);
      await completeEvent(admin, event.id, "failed", leaseToken);
      return NextResponse.json({ error: "sync failed" }, { status: 500 });
    }

    // ---- Mark event processed ----
    await completeEvent(admin, event.id, "processed", leaseToken);
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("[webhook] unexpected error", err);
    await completeEvent(admin, event.id, "failed", leaseToken);
    return NextResponse.json({ error: "internal error" }, { status: 500 });
  }
}
