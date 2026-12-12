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
// Subscription status → Verse entitlement mapping.
//
// Stripe subscription statuses (as of Stripe API 2024-12):
//   incomplete | incomplete_expired | trialing | active | past_due |
//   canceled | unpaid | paused
//
// Design policy:
//   - Only "active" and "trialing" grant full paid access.
//   - "past_due" gets a grace period: access continues, but we store the
//     real status so the UI can warn the author to update payment.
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
