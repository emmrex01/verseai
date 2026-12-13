import Stripe from "stripe";
import { env } from "@/lib/env";
import type { PlanId } from "@/lib/plans";

let stripe: Stripe | null = null;
export function getStripe(): Stripe {
  stripe ??= new Stripe(env.stripeSecretKey());
  return stripe;
}

/** Map a Stripe price id back to a plan, using the configured env price ids. */
export function planForPrice(priceId: string | undefined): PlanId {
  if (!priceId) return "free";
  for (const plan of ["author", "pro", "studio"] as const) {
    for (const interval of ["month", "year"] as const) {
      try {
        if (env.stripePrice(plan, interval) === priceId) return plan;
      } catch {
        // price not configured
      }
    }
  }
  return "free";
}

// ---------------------------------------------------------------------------
// Webhook event types we explicitly handle.
// Unknown types are acknowledged (200) but not processed.
// ---------------------------------------------------------------------------

export const HANDLED_WEBHOOK_EVENTS = [
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;

export type HandledWebhookEvent = (typeof HANDLED_WEBHOOK_EVENTS)[number];

export function isHandledEvent(type: string): type is HandledWebhookEvent {
  return (HANDLED_WEBHOOK_EVENTS as readonly string[]).includes(type);
}

// ---------------------------------------------------------------------------
// Past-due grace period.
//
// When a subscription enters "past_due", we grant continued access for a
// limited time so the author can fix their payment method, but NOT indefinitely.
//
// The grace period is anchored to `past_due_since` — the timestamp of the
// first transition into past_due status, stored on the subscription row.
// This is NOT the same as `current_period_end`: a payment can fail before
// the billing period ends, so using `current_period_end` would give a longer
// effective grace than intended.
//
// Repeated `customer.subscription.updated` events with past_due status do
// NOT reset past_due_since — only the first transition sets it. Recovery
// to active/trialing clears it.
//
// Default: 168 hours (7 days). Configure via PAST_DUE_GRACE_HOURS env var.
// ---------------------------------------------------------------------------

export const PAST_DUE_GRACE_HOURS = (() => {
  const raw = process.env.PAST_DUE_GRACE_HOURS;
  if (!raw) return 168; // 7 days
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 168;
  return parsed;
})();

/**
 * Check whether a past_due subscription is still within its grace period.
 *
 * @param pastDueSinceIso - ISO 8601 timestamp of when the subscription first
 *   entered past_due status (from the `past_due_since` column).
 * @param nowMs - Current time in milliseconds (default: Date.now()).
 *   Exposed for testing.
 * @returns true if the grace period has NOT expired (access should continue).
 */
export function isPastDueWithinGrace(
  pastDueSinceIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  // If we don't have a past_due_since timestamp, this is likely the first
  // transition (the webhook handler will set it). We grant access on this
  // first event since the grace period effectively starts now.
  if (!pastDueSinceIso) {
    return true;
  }

  const pastDueSinceMs = new Date(pastDueSinceIso).getTime();
  if (!Number.isFinite(pastDueSinceMs)) {
    // Invalid timestamp — deny access to be safe.
    return false;
  }

  const graceDeadlineMs = pastDueSinceMs + PAST_DUE_GRACE_HOURS * 3600_000;
  return nowMs < graceDeadlineMs;
}

// ---------------------------------------------------------------------------
// Subscription status → Verse entitlement mapping.
//
// Stripe subscription statuses (as of Stripe API 2024-12):
//   incomplete | incomplete_expired | trialing | active | past_due |
//   canceled | unpaid | paused
//
// Design policy:
//   - Only "active" and "trialing" grant full paid access.
//   - "past_due" gets a grace period with a configurable duration
//     (PAST_DUE_GRACE_HOURS). The webhook handler checks the grace window
//     against current_period_end before granting access.
//   - All other statuses revert to free.
//   - Unknown statuses default to free as a safety measure — never grant
//     paid access for unrecognized values.
// ---------------------------------------------------------------------------

export interface SubscriptionEntitlement {
  /** The Verse plan to store. "keep" means preserve the current price-based plan. */
  plan: PlanId | "keep";
  /** The status to store in our subscriptions table. */
  status: string;
  /** Whether the author retains paid feature access. */
  hasAccess: boolean;
  /** If true, clear stripe_subscription_id (subscription ended). */
  clearSubscriptionId: boolean;
}

const STATUS_MAP: Record<string, SubscriptionEntitlement> = {
  active: {
    plan: "keep",
    status: "active",
    hasAccess: true,
    clearSubscriptionId: false,
  },
  trialing: {
    plan: "keep",
    status: "trialing",
    hasAccess: true,
    clearSubscriptionId: false,
  },
  past_due: {
    plan: "keep",
    status: "past_due",
    hasAccess: true, // grace period — UI should warn
    clearSubscriptionId: false,
  },
  canceled: {
    plan: "free",
    status: "canceled",
    hasAccess: false,
    clearSubscriptionId: true,
  },
  incomplete: {
    plan: "free",
    status: "incomplete",
    hasAccess: false,
    clearSubscriptionId: false,
  },
  incomplete_expired: {
    plan: "free",
    status: "incomplete_expired",
    hasAccess: false,
    clearSubscriptionId: true,
  },
  unpaid: {
    plan: "free",
    status: "unpaid",
    hasAccess: false,
    clearSubscriptionId: true,
  },
  paused: {
    plan: "free",
    status: "paused",
    hasAccess: false,
    clearSubscriptionId: false,
  },
};

/**
 * Map a Stripe subscription status to a Verse entitlement.
 * Unknown statuses never grant paid access — they fall back to free.
 */
export function entitlementForStatus(stripeStatus: string): SubscriptionEntitlement {
  return (
    STATUS_MAP[stripeStatus] ?? {
      plan: "free",
      status: stripeStatus,
      hasAccess: false,
      clearSubscriptionId: false,
    }
  );
}
