import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getStripe,
  planForPrice,
  isHandledEvent,
  entitlementForStatus,
} from "@/lib/billing/stripe";
import { env } from "@/lib/env";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum webhook body size in bytes. Stripe webhooks are typically 2–10 KB. */
const MAX_BODY_BYTES = 65_536; // 64 KB

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Atomically claim an event for processing.
 * Returns true if this delivery should process the event.
 * Uses the database to prevent concurrent duplicate processing.
 */
async function claimEvent(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  eventType: string,
): Promise<boolean> {
  const { data, error } = await admin.rpc("webhook_claim_event", {
    p_event_id: eventId,
    p_event_type: eventType,
  });
  if (error) {
    console.error("[webhook] claim_event RPC failed", error);
    throw error;
  }
  return data === true;
}

/**
 * Mark an event as processed or failed.
 */
async function completeEvent(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  status: "processed" | "failed",
): Promise<void> {
  const { error } = await admin.rpc("webhook_complete_event", {
    p_event_id: eventId,
    p_status: status,
  });
  if (error) {
    console.error("[webhook] complete_event RPC failed", error);
    // Don't throw — the subscription update already succeeded or failed.
    // The event will be cleaned up by retention, or reclaimed on retry.
  }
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

  // ---- Read raw body and verify signature ----
  // constructEvent verifies HMAC signature AND checks timestamp tolerance
  // using the Stripe SDK's default (300 seconds). We rely on that — no
  // separate timestamp verification layer.
  const rawBody = await request.text();

  if (rawBody.length > MAX_BODY_BYTES) {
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
  let claimed: boolean;
  try {
    claimed = await claimEvent(admin, event.id, event.type);
  } catch {
    // Database unreachable — fail closed. Stripe will retry.
    return NextResponse.json(
      { error: "Service temporarily unavailable" },
      { status: 503 },
    );
  }

  if (!claimed) {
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
    const entitlement = event.type === "customer.subscription.deleted"
      ? entitlementForStatus("canceled")
      : entitlementForStatus(sub.status);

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
      updated_at: new Date().toISOString(),
    };

    const userId = sub.metadata?.user_id;
    const query = userId
      ? admin.from("subscriptions").upsert({ owner_id: userId, ...row })
      : admin.from("subscriptions").update(row).eq("stripe_customer_id", customerId);

    const { error } = await query;
    if (error) {
      console.error("[webhook] subscription sync failed", error);
      await completeEvent(admin, event.id, "failed");
      return NextResponse.json({ error: "sync failed" }, { status: 500 });
    }

    // ---- Mark event processed ----
    await completeEvent(admin, event.id, "processed");
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("[webhook] unexpected error", err);
    await completeEvent(admin, event.id, "failed");
    return NextResponse.json({ error: "internal error" }, { status: 500 });
  }
}
