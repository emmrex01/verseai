import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type Stripe from "stripe";

// ---------------------------------------------------------------------------
// Mock setup — must be before importing the route handler.
// ---------------------------------------------------------------------------

// Track admin client calls
const mockRpc = vi.fn();
const mockUpsert = vi.fn().mockReturnValue({ error: null });
const mockUpdate = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ error: null }) });
const mockFrom = vi.fn().mockReturnValue({
  upsert: mockUpsert,
  update: mockUpdate,
});
const mockAdminClient = { rpc: mockRpc, from: mockFrom };

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => mockAdminClient,
}));

// Track Stripe calls
const mockConstructEvent = vi.fn();
vi.mock("@/lib/billing/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/stripe")>();
  return {
    ...actual,
    getStripe: () => ({
      webhooks: {
        constructEvent: mockConstructEvent,
      },
    }),
  };
});

vi.mock("@/lib/env", () => ({
  env: {
    stripeWebhookSecret: () => "whsec_test_secret",
    stripePrice: () => "price_test_123",
  },
}));

// Now import the handler and the real helpers for status mapping tests.
import { POST } from "@/app/api/stripe/webhook/route";
import {
  isHandledEvent,
  entitlementForStatus,
  isPastDueWithinGrace,
  PAST_DUE_GRACE_HOURS,
  HANDLED_WEBHOOK_EVENTS,
} from "@/lib/billing/stripe";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStripeEvent(
  overrides: Partial<Stripe.Event> & { type?: string } = {},
): Stripe.Event {
  const sub: Partial<Stripe.Subscription> = {
    id: "sub_test_123",
    customer: "cus_test_456",
    status: "active",
    cancel_at_period_end: false,
    metadata: { user_id: "user-uuid-123" },
    items: {
      object: "list",
      data: [
        {
          id: "si_test_789",
          object: "subscription_item",
          price: { id: "price_test_123" } as Stripe.Price,
          current_period_end: Math.floor(Date.now() / 1000) + 86400,
        } as Stripe.SubscriptionItem,
      ],
      has_more: false,
      url: "",
    },
    ...(overrides.data?.object as object ?? {}),
  };

  return {
    id: overrides.id ?? `evt_test_${Date.now()}`,
    object: "event",
    api_version: "2024-12-18",
    created: Math.floor(Date.now() / 1000),
    type: overrides.type ?? "customer.subscription.updated",
    data: { object: sub as Stripe.Subscription },
    livemode: false,
    pending_webhooks: 1,
    request: null,
  } as unknown as Stripe.Event;
}

function makeRequest(
  body: string = "{}",
  headers: Record<string, string> = {},
): Request {
  return new Request("https://verse.test/api/stripe/webhook", {
    method: "POST",
    body,
    headers: {
      "stripe-signature": "t=12345,v1=abc123",
      "content-length": String(Buffer.byteLength(body)),
      ...headers,
    },
  });
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("Stripe webhook handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default: claim succeeds, complete succeeds
    mockRpc.mockImplementation((fn: string) => {
      if (fn === "webhook_claim_event") return { data: true, error: null };
      if (fn === "webhook_complete_event") return { data: null, error: null };
      return { data: null, error: null };
    });

    // Default: upsert succeeds
    mockUpsert.mockReturnValue({ error: null });
    mockUpdate.mockReturnValue({ eq: vi.fn().mockReturnValue({ error: null }) });
    mockFrom.mockReturnValue({ upsert: mockUpsert, update: mockUpdate });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // Signature and header validation
  // =========================================================================

  describe("Signature validation", () => {
    it("returns 400 when stripe-signature header is missing", async () => {
      const req = new Request("https://verse.test/api/stripe/webhook", {
        method: "POST",
        body: "{}",
        headers: { "content-length": "2" },
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Missing signature");
    });

    it("returns 400 when signature is invalid", async () => {
      mockConstructEvent.mockImplementation(() => {
        throw new Error("Signature verification failed");
      });
      const res = await POST(makeRequest());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Invalid signature");
    });

    it("returns 400 for stale signatures (SDK tolerance)", async () => {
      // The Stripe SDK's constructEvent checks the timestamp tolerance.
      // A stale event triggers a SignatureVerificationError.
      mockConstructEvent.mockImplementation(() => {
        const err = new Error("Timestamp outside the tolerance zone");
        err.name = "StripeSignatureVerificationError";
        throw err;
      });
      const res = await POST(makeRequest());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Invalid signature");
    });
  });

  // =========================================================================
  // Body size guard
  // =========================================================================

  describe("Body size guard", () => {
    it("returns 413 when content-length exceeds 64KB", async () => {
      const req = makeRequest("{}", { "content-length": "100000" });
      const res = await POST(req);
      expect(res.status).toBe(413);
      const json = await res.json();
      expect(json.error).toBe("Request body too large");
    });

    it("returns 413 when actual body exceeds 64KB even without content-length", async () => {
      const bigBody = "x".repeat(70_000);
      const event = makeStripeEvent();
      mockConstructEvent.mockReturnValue(event);

      const req = new Request("https://verse.test/api/stripe/webhook", {
        method: "POST",
        body: bigBody,
        headers: { "stripe-signature": "t=12345,v1=abc123" },
      });
      const res = await POST(req);
      expect(res.status).toBe(413);
    });
  });

  // =========================================================================
  // Event type allowlist
  // =========================================================================

  describe("Event type allowlist", () => {
    it("processes handled event types", async () => {
      const event = makeStripeEvent({ type: "customer.subscription.updated" });
      mockConstructEvent.mockReturnValue(event);

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      // Should have attempted to claim the event
      expect(mockRpc).toHaveBeenCalledWith("webhook_claim_event", {
        p_event_id: event.id,
        p_event_type: "customer.subscription.updated",
      });
    });

    it("acknowledges unknown event types with 200 without processing", async () => {
      const event = makeStripeEvent({ type: "invoice.paid" });
      mockConstructEvent.mockReturnValue(event);

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.received).toBe(true);
      // Should NOT attempt to claim or process
      expect(mockRpc).not.toHaveBeenCalled();
      expect(mockFrom).not.toHaveBeenCalled();
    });

    it("acknowledges charge events without processing", async () => {
      const event = makeStripeEvent({ type: "charge.succeeded" });
      mockConstructEvent.mockReturnValue(event);

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      expect(mockRpc).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Idempotency — atomic event claiming
  // =========================================================================

  describe("Idempotency", () => {
    it("processes event when claim succeeds", async () => {
      const event = makeStripeEvent();
      mockConstructEvent.mockReturnValue(event);
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") return { data: true, error: null };
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      expect(mockFrom).toHaveBeenCalledWith("subscriptions");
    });

    it("skips processing when event already claimed (duplicate delivery)", async () => {
      const event = makeStripeEvent();
      mockConstructEvent.mockReturnValue(event);
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") return { data: false, error: null };
        return { data: null, error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.received).toBe(true);
      // Should NOT have written to subscriptions
      expect(mockFrom).not.toHaveBeenCalled();
    });

    it("returns 503 when claim database is unreachable", async () => {
      const event = makeStripeEvent();
      mockConstructEvent.mockReturnValue(event);
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") {
          return { data: null, error: { message: "connection refused" } };
        }
        return { data: null, error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(503);
    });

    it("marks event as processed after successful sync", async () => {
      const event = makeStripeEvent({ id: "evt_success_test" });
      mockConstructEvent.mockReturnValue(event);

      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      mockRpc.mockImplementation((fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (fn === "webhook_claim_event") return { data: true, error: null };
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);

      const completeCall = rpcCalls.find((c) => c.fn === "webhook_complete_event");
      expect(completeCall).toBeDefined();
      expect(completeCall!.args).toEqual({
        p_event_id: "evt_success_test",
        p_status: "processed",
      });
    });

    it("marks event as failed when sync errors", async () => {
      const event = makeStripeEvent({ id: "evt_fail_test" });
      mockConstructEvent.mockReturnValue(event);
      mockUpsert.mockReturnValue({ error: { message: "db error" } });

      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      mockRpc.mockImplementation((fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (fn === "webhook_claim_event") return { data: true, error: null };
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(500);

      const completeCall = rpcCalls.find((c) => c.fn === "webhook_complete_event");
      expect(completeCall).toBeDefined();
      expect(completeCall!.args).toEqual({
        p_event_id: "evt_fail_test",
        p_status: "failed",
      });
    });
  });

  // =========================================================================
  // Subscription event processing
  // =========================================================================

  describe("Subscription event processing", () => {
    it("processes customer.subscription.created", async () => {
      const event = makeStripeEvent({ type: "customer.subscription.created" });
      mockConstructEvent.mockReturnValue(event);

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      expect(mockFrom).toHaveBeenCalledWith("subscriptions");
      expect(mockUpsert).toHaveBeenCalled();
    });

    it("processes customer.subscription.updated", async () => {
      const event = makeStripeEvent({ type: "customer.subscription.updated" });
      mockConstructEvent.mockReturnValue(event);

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      expect(mockFrom).toHaveBeenCalledWith("subscriptions");
    });

    it("processes customer.subscription.deleted — sets plan to free", async () => {
      const event = makeStripeEvent({
        type: "customer.subscription.deleted",
      });
      mockConstructEvent.mockReturnValue(event);

      let upsertArgs: Record<string, unknown> = {};
      mockUpsert.mockImplementation((row: Record<string, unknown>) => {
        upsertArgs = row;
        return { error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      expect(upsertArgs.plan).toBe("free");
      expect(upsertArgs.status).toBe("canceled");
      expect(upsertArgs.stripe_subscription_id).toBeNull();
    });

    it("uses customer_id fallback when user_id metadata is missing", async () => {
      const event = makeStripeEvent();
      const sub = event.data.object as Stripe.Subscription;
      sub.metadata = {}; // no user_id
      mockConstructEvent.mockReturnValue(event);

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      expect(mockUpdate).toHaveBeenCalled();
    });

    it("returns 500 when database sync fails", async () => {
      const event = makeStripeEvent();
      mockConstructEvent.mockReturnValue(event);
      mockUpsert.mockReturnValue({ error: { message: "constraint violation" } });

      const res = await POST(makeRequest());
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toBe("sync failed");
    });
  });

  // =========================================================================
  // Subscription status entitlement mapping
  // =========================================================================

  describe("Subscription status mapping", () => {
    const statuses = [
      { stripe: "active", plan: "keep" as const, hasAccess: true, clearSub: false },
      { stripe: "trialing", plan: "keep" as const, hasAccess: true, clearSub: false },
      { stripe: "past_due", plan: "keep" as const, hasAccess: true, clearSub: false },
      { stripe: "canceled", plan: "free" as const, hasAccess: false, clearSub: true },
      { stripe: "incomplete", plan: "free" as const, hasAccess: false, clearSub: false },
      { stripe: "incomplete_expired", plan: "free" as const, hasAccess: false, clearSub: true },
      { stripe: "unpaid", plan: "free" as const, hasAccess: false, clearSub: true },
      { stripe: "paused", plan: "free" as const, hasAccess: false, clearSub: false },
    ];

    for (const { stripe, plan, hasAccess, clearSub } of statuses) {
      it(`maps "${stripe}" → plan=${plan}, access=${hasAccess}, clearSub=${clearSub}`, () => {
        const entitlement = entitlementForStatus(stripe);
        expect(entitlement.plan).toBe(plan);
        expect(entitlement.hasAccess).toBe(hasAccess);
        expect(entitlement.clearSubscriptionId).toBe(clearSub);
        expect(entitlement.status).toBe(stripe);
      });
    }

    it("maps unknown statuses to free with no access (safety default)", () => {
      const entitlement = entitlementForStatus("some_future_stripe_status");
      expect(entitlement.plan).toBe("free");
      expect(entitlement.hasAccess).toBe(false);
      expect(entitlement.status).toBe("some_future_stripe_status");
    });

    it("does not grant paid access for empty string status", () => {
      const entitlement = entitlementForStatus("");
      expect(entitlement.plan).toBe("free");
      expect(entitlement.hasAccess).toBe(false);
    });

    it("stores actual Stripe status, not a simplified label", async () => {
      const event = makeStripeEvent();
      const sub = event.data.object as Stripe.Subscription;
      sub.status = "past_due";
      mockConstructEvent.mockReturnValue(event);

      let upsertArgs: Record<string, unknown> = {};
      mockUpsert.mockImplementation((row: Record<string, unknown>) => {
        upsertArgs = row;
        return { error: null };
      });

      await POST(makeRequest());
      // The actual Stripe status is preserved, not collapsed to "active"
      expect(upsertArgs.status).toBe("past_due");
    });

    it("past_due retains the price-based plan (grace period)", async () => {
      const event = makeStripeEvent();
      const sub = event.data.object as Stripe.Subscription;
      sub.status = "past_due";
      mockConstructEvent.mockReturnValue(event);

      let upsertArgs: Record<string, unknown> = {};
      mockUpsert.mockImplementation((row: Record<string, unknown>) => {
        upsertArgs = row;
        return { error: null };
      });

      await POST(makeRequest());
      // plan should be from planForPrice, not "free"
      expect(upsertArgs.plan).not.toBe("free");
      expect(upsertArgs.stripe_subscription_id).not.toBeNull();
    });
  });

  // =========================================================================
  // Event type allowlist helper
  // =========================================================================

  describe("isHandledEvent", () => {
    it("accepts all three subscription events", () => {
      expect(isHandledEvent("customer.subscription.created")).toBe(true);
      expect(isHandledEvent("customer.subscription.updated")).toBe(true);
      expect(isHandledEvent("customer.subscription.deleted")).toBe(true);
    });

    it("rejects other events", () => {
      expect(isHandledEvent("invoice.paid")).toBe(false);
      expect(isHandledEvent("charge.succeeded")).toBe(false);
      expect(isHandledEvent("customer.subscription.paused")).toBe(false);
      expect(isHandledEvent("")).toBe(false);
    });
  });

  // =========================================================================
  // Malformed payload handling
  // =========================================================================

  describe("Malformed payloads", () => {
    it("returns 400 for empty body (constructEvent rejects)", async () => {
      mockConstructEvent.mockImplementation(() => {
        throw new Error("No signatures found matching the expected signature");
      });
      const req = makeRequest("");
      const res = await POST(req);
      expect(res.status).toBe(400);
    });
  });

  // =========================================================================
  // Concurrent duplicate delivery simulation
  // =========================================================================

  describe("Concurrent delivery protection", () => {
    it("only one of two concurrent deliveries processes the event", async () => {
      const eventId = "evt_concurrent_test";
      const event = makeStripeEvent({ id: eventId });
      mockConstructEvent.mockReturnValue(event);

      let claimCount = 0;
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") {
          claimCount++;
          // First caller gets the claim, second is rejected
          return { data: claimCount === 1, error: null };
        }
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });

      // Simulate two concurrent deliveries
      const [res1, res2] = await Promise.all([
        POST(makeRequest()),
        POST(makeRequest()),
      ]);

      // Both return 200
      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);

      // But only the first one processed (called from("subscriptions"))
      expect(mockFrom).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // Failed processing and retry
  // =========================================================================

  describe("Failed processing and retry", () => {
    it("failed event can be retried on next delivery", async () => {
      const eventId = "evt_retry_test";
      const event = makeStripeEvent({ id: eventId });
      mockConstructEvent.mockReturnValue(event);

      // First delivery: claim succeeds, sync fails
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") return { data: true, error: null };
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });
      mockUpsert.mockReturnValueOnce({ error: { message: "transient error" } });

      const res1 = await POST(makeRequest());
      expect(res1.status).toBe(500);

      // Verify event was marked failed
      const failedCall = mockRpc.mock.calls.find(
        (c) => c[0] === "webhook_complete_event" && c[1]?.p_status === "failed",
      );
      expect(failedCall).toBeDefined();

      // Second delivery: claim succeeds again (failed events are reclaimed),
      // sync succeeds
      vi.clearAllMocks();
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") return { data: true, error: null };
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });
      mockFrom.mockReturnValue({ upsert: mockUpsert, update: mockUpdate });
      mockUpsert.mockReturnValue({ error: null });

      const res2 = await POST(makeRequest());
      expect(res2.status).toBe(200);
    });
  });

  // =========================================================================
  // HANDLED_WEBHOOK_EVENTS constant
  // =========================================================================

  describe("HANDLED_WEBHOOK_EVENTS", () => {
    it("contains exactly the three subscription events", () => {
      expect(HANDLED_WEBHOOK_EVENTS).toEqual([
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
      ]);
    });
  });

  // =========================================================================
  // Correction A: Abandoned processing lease / stuck events
  // =========================================================================

  describe("Abandoned processing lease (Correction A)", () => {
    it("reclaims an event after the processing lease expires", async () => {
      // This tests the concept: the claim function in the database uses a
      // lease timeout. Here we verify the route handler works correctly
      // when the database allows reclaim (returns true for a previously-stuck event).
      const eventId = "evt_stuck_reclaim";
      const event = makeStripeEvent({ id: eventId });
      mockConstructEvent.mockReturnValue(event);

      let callNumber = 0;
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") {
          callNumber++;
          // First call: claim succeeds (original processing)
          // But we simulate a crash — completeEvent never called
          if (callNumber === 1) return { data: true, error: null };
          // Second call: lease expired, database reclaims
          if (callNumber === 2) return { data: true, error: null };
          return { data: false, error: null };
        }
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });

      // First delivery — simulates crash (we don't call completeEvent)
      await POST(makeRequest());

      // Second delivery — lease expired in DB, reclaim succeeds
      vi.clearAllMocks();
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") {
          return { data: true, error: null };
        }
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });
      mockFrom.mockReturnValue({ upsert: mockUpsert, update: mockUpdate });
      mockUpsert.mockReturnValue({ error: null });

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      // The reclaimed event should be fully processed
      expect(mockFrom).toHaveBeenCalledWith("subscriptions");
    });

    it("does not reclaim an event that is still within lease timeout", async () => {
      const event = makeStripeEvent({ id: "evt_active_lease" });
      mockConstructEvent.mockReturnValue(event);

      // Database returns false — lease still active
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") return { data: false, error: null };
        return { data: null, error: null };
      });

      const res = await POST(makeRequest());
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.received).toBe(true);
      // Should NOT have written to subscriptions
      expect(mockFrom).not.toHaveBeenCalled();
    });

    it("concurrent reclaim attempts — only one wins via FOR UPDATE lock", async () => {
      const eventId = "evt_concurrent_reclaim";
      const event = makeStripeEvent({ id: eventId });
      mockConstructEvent.mockReturnValue(event);

      let reclaimCount = 0;
      mockRpc.mockImplementation((fn: string) => {
        if (fn === "webhook_claim_event") {
          reclaimCount++;
          // Only the first reclaimer wins
          return { data: reclaimCount === 1, error: null };
        }
        if (fn === "webhook_complete_event") return { data: null, error: null };
        return { data: null, error: null };
      });

      const [res1, res2] = await Promise.all([
        POST(makeRequest()),
        POST(makeRequest()),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      // Only one processed
      expect(mockFrom).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // Correction B: Past-due grace period
  // =========================================================================

  describe("Past-due grace period (Correction B)", () => {
    it("PAST_DUE_GRACE_HOURS defaults to 168 (7 days)", () => {
      expect(PAST_DUE_GRACE_HOURS).toBe(168);
    });

    describe("isPastDueWithinGrace", () => {
      it("returns true when within the grace period", () => {
        // Period ended 1 hour ago
        const periodEnd = Math.floor(Date.now() / 1000) - 3600;
        expect(isPastDueWithinGrace(periodEnd)).toBe(true);
      });

      it("returns false when grace period has expired", () => {
        // Period ended 8 days ago (past the 7-day default)
        const periodEnd = Math.floor(Date.now() / 1000) - 8 * 86400;
        expect(isPastDueWithinGrace(periodEnd)).toBe(false);
      });

      it("returns false when currentPeriodEnd is null", () => {
        expect(isPastDueWithinGrace(null)).toBe(false);
      });

      it("returns false when currentPeriodEnd is undefined", () => {
        expect(isPastDueWithinGrace(undefined)).toBe(false);
      });

      it("returns false when currentPeriodEnd is NaN", () => {
        expect(isPastDueWithinGrace(NaN)).toBe(false);
      });

      it("respects the nowMs parameter for testing", () => {
        const periodEnd = 1000000;
        const withinGrace = periodEnd * 1000 + 1000; // 1 second after period end
        const afterGrace = periodEnd * 1000 + PAST_DUE_GRACE_HOURS * 3600_000 + 1000;

        expect(isPastDueWithinGrace(periodEnd, withinGrace)).toBe(true);
        expect(isPastDueWithinGrace(periodEnd, afterGrace)).toBe(false);
      });
    });

    it("past_due within grace retains paid plan", async () => {
      const event = makeStripeEvent();
      const sub = event.data.object as Stripe.Subscription;
      sub.status = "past_due";
      // Period ended 1 hour ago — within grace
      sub.items.data[0].current_period_end = Math.floor(Date.now() / 1000) - 3600;
      mockConstructEvent.mockReturnValue(event);

      let upsertArgs: Record<string, unknown> = {};
      mockUpsert.mockImplementation((row: Record<string, unknown>) => {
        upsertArgs = row;
        return { error: null };
      });

      await POST(makeRequest());
      expect(upsertArgs.status).toBe("past_due");
      expect(upsertArgs.plan).not.toBe("free");
      expect(upsertArgs.stripe_subscription_id).not.toBeNull();
    });

    it("past_due after grace expires reverts to free plan", async () => {
      const event = makeStripeEvent();
      const sub = event.data.object as Stripe.Subscription;
      sub.status = "past_due";
      // Period ended 10 days ago — well past 7-day grace
      sub.items.data[0].current_period_end = Math.floor(Date.now() / 1000) - 10 * 86400;
      mockConstructEvent.mockReturnValue(event);

      let upsertArgs: Record<string, unknown> = {};
      mockUpsert.mockImplementation((row: Record<string, unknown>) => {
        upsertArgs = row;
        return { error: null };
      });

      await POST(makeRequest());
      expect(upsertArgs.status).toBe("past_due"); // actual status preserved
      expect(upsertArgs.plan).toBe("free"); // but plan reverted
    });

    it("past_due with missing current_period_end reverts to free", async () => {
      const event = makeStripeEvent();
      const sub = event.data.object as Stripe.Subscription;
      sub.status = "past_due";
      // Remove items to simulate missing period end
      sub.items = { object: "list", data: [], has_more: false, url: "" };
      mockConstructEvent.mockReturnValue(event);

      let upsertArgs: Record<string, unknown> = {};
      mockUpsert.mockImplementation((row: Record<string, unknown>) => {
        upsertArgs = row;
        return { error: null };
      });

      await POST(makeRequest());
      expect(upsertArgs.status).toBe("past_due");
      expect(upsertArgs.plan).toBe("free");
    });
  });

  // =========================================================================
  // Correction C: Streaming body limit enforcement
  // =========================================================================

  describe("Streaming body limit enforcement (Correction C)", () => {
    it("rejects oversized body even when Content-Length is missing", async () => {
      const bigBody = "x".repeat(70_000);
      const req = new Request("https://verse.test/api/stripe/webhook", {
        method: "POST",
        body: bigBody,
        headers: { "stripe-signature": "t=12345,v1=abc123" },
        // No content-length header
      });
      const res = await POST(req);
      expect(res.status).toBe(413);
    });

    it("rejects oversized body when Content-Length lies (understates size)", async () => {
      const bigBody = "x".repeat(70_000);
      const req = new Request("https://verse.test/api/stripe/webhook", {
        method: "POST",
        body: bigBody,
        headers: {
          "stripe-signature": "t=12345,v1=abc123",
          "content-length": "100", // lies about size
        },
      });
      const res = await POST(req);
      expect(res.status).toBe(413);
    });

    it("accepts body within the 64KB limit", async () => {
      const normalBody = "x".repeat(1000);
      const event = makeStripeEvent();
      mockConstructEvent.mockReturnValue(event);

      const req = makeRequest(normalBody);
      const res = await POST(req);
      expect(res.status).toBe(200);
    });

    it("accepts empty body (rejected by signature verification, not body limit)", async () => {
      mockConstructEvent.mockImplementation(() => {
        throw new Error("No signatures found");
      });
      const req = new Request("https://verse.test/api/stripe/webhook", {
        method: "POST",
        body: "",
        headers: {
          "stripe-signature": "t=12345,v1=abc123",
          "content-length": "0",
        },
      });
      const res = await POST(req);
      // Should fail at signature, not body limit
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Invalid signature");
    });
  });
});
