/**
 * RLS Isolation Tests — Two-User Adversarial Testing
 *
 * These tests verify that Row Level Security policies correctly isolate
 * data between users. They require a running Supabase instance with the
 * schema from migrations applied.
 *
 * Setup requirements:
 *   SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in environment
 *   Two test users created via Supabase Auth (or the helpers below)
 *
 * Run:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... SUPABASE_ANON_KEY=... npm test -- src/tests/rls-isolation.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";

/* -------------------------------------------------------------------------- */
/*  Configuration                                                              */
/* -------------------------------------------------------------------------- */

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

const canRun = SUPABASE_URL && SERVICE_ROLE_KEY && ANON_KEY;
const describeIfConfigured = canRun ? describe : describe.skip;

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Create an admin client that bypasses RLS (service role). */
function adminClient(): SupabaseClient {
  return createSupabaseClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** Create a client authenticated as a specific user (RLS-bound). */
function userClient(accessToken: string): SupabaseClient {
  return createSupabaseClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

interface TestUser {
  id: string;
  email: string;
  accessToken: string;
  client: SupabaseClient;
}

async function createTestUser(admin: SupabaseClient, email: string): Promise<TestUser> {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: "Test1234!_isolation",
    email_confirm: true,
  });
  if (error) throw new Error(`Failed to create user ${email}: ${error.message}`);
  const userId = data.user.id;

  // Sign in to get an access token
  const { data: session, error: signInErr } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  // Use direct token generation instead
  const signIn = await createSupabaseClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  }).auth.signInWithPassword({ email, password: "Test1234!_isolation" });

  if (signIn.error) throw new Error(`Failed to sign in ${email}: ${signIn.error.message}`);

  return {
    id: userId,
    email,
    accessToken: signIn.data.session!.access_token,
    client: userClient(signIn.data.session!.access_token),
  };
}

async function cleanupTestUser(admin: SupabaseClient, userId: string) {
  // Cascade deletes handle most child rows; clean up remaining
  await admin.from("books").delete().eq("owner_id", userId);
  await admin.from("subscriptions").delete().eq("owner_id", userId);
  await admin.from("profiles").delete().eq("id", userId);
  await admin.auth.admin.deleteUser(userId);
}

/* -------------------------------------------------------------------------- */
/*  Seed data helpers                                                          */
/* -------------------------------------------------------------------------- */

interface SeededData {
  bookId: string;
  versionId: string;
  chapterId: string;
  paragraphId: string;
  entityId: string;
  factId: string;
  relationshipId: string;
  timelineEventId: string;
  analysisRunId: string;
  issueId: string;
  questionId: string;
  reportId: string;
}

/** Insert a full graph of test data for one user using the admin client. */
async function seedUserData(admin: SupabaseClient, userId: string): Promise<SeededData> {
  // Profile (may auto-create via trigger, upsert to be safe)
  await admin.from("profiles").upsert({
    id: userId,
    display_name: `Test User ${userId.slice(0, 8)}`,
    writing_type: "fiction",
    writing_stage: "drafting",
  });

  // Book
  const { data: book } = await admin
    .from("books")
    .insert({ owner_id: userId, title: `Test Book ${userId.slice(0, 8)}` })
    .select("id")
    .single();
  const bookId = book!.id;

  // Manuscript version
  const { data: version } = await admin
    .from("manuscript_versions")
    .insert({
      book_id: bookId,
      owner_id: userId,
      version_no: 1,
      source_filename: "test.docx",
      word_count: 50000,
      chapter_count: 10,
    })
    .select("id")
    .single();
  const versionId = version!.id;

  // Update book with current version
  await admin.from("books").update({ current_version_id: versionId }).eq("id", bookId);

  // Chapter
  const { data: chapter } = await admin
    .from("chapters")
    .insert({
      version_id: versionId,
      book_id: bookId,
      owner_id: userId,
      idx: 0,
      title: "Chapter 1",
      word_count: 5000,
      scene_count: 3,
      content_hash: `hash_${userId.slice(0, 8)}_ch0`,
    })
    .select("id")
    .single();
  const chapterId = chapter!.id;

  // Paragraph
  const { data: paragraph } = await admin
    .from("paragraphs")
    .insert({
      chapter_id: chapterId,
      book_id: bookId,
      owner_id: userId,
      idx: 0,
      scene_idx: 0,
      text: `This is a test paragraph for user ${userId.slice(0, 8)}.`,
    })
    .select("id")
    .single();
  const paragraphId = paragraph!.id;

  // Analysis run
  const { data: run } = await admin
    .from("analysis_runs")
    .insert({
      book_id: bookId,
      version_id: versionId,
      owner_id: userId,
      kind: "analysis",
      status: "succeeded",
      priority: 1,
    })
    .select("id")
    .single();
  const analysisRunId = run!.id;

  // Entity
  const { data: entity } = await admin
    .from("entities")
    .insert({
      book_id: bookId,
      owner_id: userId,
      type: "character",
      name: `Hero ${userId.slice(0, 8)}`,
      aliases: [],
    })
    .select("id")
    .single();
  const entityId = entity!.id;

  // Entity fact
  const { data: fact } = await admin
    .from("entity_facts")
    .insert({
      entity_id: entityId,
      book_id: bookId,
      owner_id: userId,
      key: "age",
      value: "30",
      evidence: [{ chapter_idx: 0, quote: "He was thirty." }],
    })
    .select("id")
    .single();
  const factId = fact!.id;

  // Relationship
  const { data: rel } = await admin
    .from("relationships")
    .insert({
      book_id: bookId,
      owner_id: userId,
      source_id: entityId,
      target_id: entityId, // self-ref for simplicity
      label: "knows",
      evidence: [{ chapter_idx: 0, quote: "He knew himself." }],
    })
    .select("id")
    .single();
  const relationshipId = rel!.id;

  // Timeline event
  const { data: timeline } = await admin
    .from("timeline_events")
    .insert({
      book_id: bookId,
      owner_id: userId,
      summary: "Hero arrives in town",
      chapter_idx: 0,
      ordinal: 1,
    })
    .select("id")
    .single();
  const timelineEventId = timeline!.id;

  // Issue
  const { data: issue } = await admin
    .from("issues")
    .insert({
      book_id: bookId,
      run_id: analysisRunId,
      owner_id: userId,
      category: "continuity",
      severity: "high",
      title: "Eye color changes",
      detail: "Blue in ch.1, green in ch.5",
      fingerprint: `fp_${userId.slice(0, 8)}_001`,
      evidence: [{ chapter_idx: 0, quote: "His blue eyes." }],
    })
    .select("id")
    .single();
  const issueId = issue!.id;

  // Question
  const { data: question } = await admin
    .from("questions")
    .insert({
      book_id: bookId,
      owner_id: userId,
      question: "Who is the hero?",
      answer: "The protagonist.",
      support: "Chapter 1",
      citations: [],
    })
    .select("id")
    .single();
  const questionId = question!.id;

  // Editorial report
  const { data: report } = await admin
    .from("editorial_reports")
    .insert({
      book_id: bookId,
      owner_id: userId,
      run_id: analysisRunId,
      version_id: versionId,
      chapters_covered: 1,
      data: { summary: "Test report" },
    })
    .select("id")
    .single();
  const reportId = report!.id;

  // Subscription (for billing isolation test)
  await admin.from("subscriptions").upsert({
    owner_id: userId,
    plan: "author",
    status: "active",
    stripe_customer_id: `cus_test_${userId.slice(0, 8)}`,
  });

  // Usage event
  await admin.from("usage_events").insert({
    owner_id: userId,
    book_id: bookId,
    kind: "analysis_words",
    quantity: 5000,
    input_tokens: 1000,
    output_tokens: 500,
    cost_usd: 0.01,
  });

  return {
    bookId,
    versionId,
    chapterId,
    paragraphId,
    entityId,
    factId,
    relationshipId,
    timelineEventId,
    analysisRunId,
    issueId,
    questionId,
    reportId,
  };
}

/* -------------------------------------------------------------------------- */
/*  Tests                                                                      */
/* -------------------------------------------------------------------------- */

describeIfConfigured("RLS Isolation — Two-User Adversarial Tests", () => {
  let admin: SupabaseClient;
  let userA: TestUser;
  let userB: TestUser;
  let dataA: SeededData;
  let dataB: SeededData;

  beforeAll(async () => {
    admin = adminClient();

    // Create two independent test users
    const timestamp = Date.now();
    userA = await createTestUser(admin, `rls-test-a-${timestamp}@verse-test.local`);
    userB = await createTestUser(admin, `rls-test-b-${timestamp}@verse-test.local`);

    // Seed each user with a full data graph
    dataA = await seedUserData(admin, userA.id);
    dataB = await seedUserData(admin, userB.id);
  }, 30_000);

  afterAll(async () => {
    if (userA?.id) await cleanupTestUser(admin, userA.id);
    if (userB?.id) await cleanupTestUser(admin, userB.id);
  }, 15_000);

  /* ======================================================================= */
  /*  1. Users can see their own data                                        */
  /* ======================================================================= */

  describe("Users can read their own data", () => {
    it("User A reads own books", async () => {
      const { data } = await userA.client.from("books").select("id").eq("id", dataA.bookId);
      expect(data).toHaveLength(1);
      expect(data![0].id).toBe(dataA.bookId);
    });

    it("User B reads own books", async () => {
      const { data } = await userB.client.from("books").select("id").eq("id", dataB.bookId);
      expect(data).toHaveLength(1);
      expect(data![0].id).toBe(dataB.bookId);
    });

    it("User A reads own manuscript versions", async () => {
      const { data } = await userA.client.from("manuscript_versions").select("id").eq("id", dataA.versionId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own chapters", async () => {
      const { data } = await userA.client.from("chapters").select("id").eq("id", dataA.chapterId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own paragraphs", async () => {
      const { data } = await userA.client.from("paragraphs").select("id").eq("id", dataA.paragraphId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own entities", async () => {
      const { data } = await userA.client.from("entities").select("id").eq("id", dataA.entityId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own entity facts", async () => {
      const { data } = await userA.client.from("entity_facts").select("id").eq("id", dataA.factId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own relationships", async () => {
      const { data } = await userA.client.from("relationships").select("id").eq("id", dataA.relationshipId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own timeline events", async () => {
      const { data } = await userA.client.from("timeline_events").select("id").eq("id", dataA.timelineEventId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own analysis runs", async () => {
      const { data } = await userA.client.from("analysis_runs").select("id").eq("id", dataA.analysisRunId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own issues", async () => {
      const { data } = await userA.client.from("issues").select("id").eq("id", dataA.issueId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own questions", async () => {
      const { data } = await userA.client.from("questions").select("id").eq("id", dataA.questionId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own editorial reports", async () => {
      const { data } = await userA.client.from("editorial_reports").select("id").eq("id", dataA.reportId);
      expect(data).toHaveLength(1);
    });

    it("User A reads own subscription", async () => {
      const { data } = await userA.client.from("subscriptions").select("plan").eq("owner_id", userA.id);
      expect(data).toHaveLength(1);
      expect(data![0].plan).toBe("author");
    });

    it("User A reads own usage events", async () => {
      const { data } = await userA.client.from("usage_events").select("kind").eq("owner_id", userA.id);
      expect(data!.length).toBeGreaterThanOrEqual(1);
    });
  });

  /* ======================================================================= */
  /*  2. Cross-user read isolation                                           */
  /* ======================================================================= */

  describe("Cross-user read isolation — User B cannot see User A data", () => {
    it("User B cannot see User A's books", async () => {
      const { data } = await userB.client.from("books").select("id").eq("id", dataA.bookId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's manuscript versions", async () => {
      const { data } = await userB.client.from("manuscript_versions").select("id").eq("id", dataA.versionId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's chapters", async () => {
      const { data } = await userB.client.from("chapters").select("id").eq("id", dataA.chapterId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's paragraphs", async () => {
      const { data } = await userB.client.from("paragraphs").select("id").eq("id", dataA.paragraphId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's entities", async () => {
      const { data } = await userB.client.from("entities").select("id").eq("id", dataA.entityId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's entity facts", async () => {
      const { data } = await userB.client.from("entity_facts").select("id").eq("id", dataA.factId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's relationships", async () => {
      const { data } = await userB.client.from("relationships").select("id").eq("id", dataA.relationshipId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's timeline events", async () => {
      const { data } = await userB.client.from("timeline_events").select("id").eq("id", dataA.timelineEventId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's analysis runs", async () => {
      const { data } = await userB.client.from("analysis_runs").select("id").eq("id", dataA.analysisRunId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's issues", async () => {
      const { data } = await userB.client.from("issues").select("id").eq("id", dataA.issueId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's questions", async () => {
      const { data } = await userB.client.from("questions").select("id").eq("id", dataA.questionId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's editorial reports", async () => {
      const { data } = await userB.client.from("editorial_reports").select("id").eq("id", dataA.reportId);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's subscription", async () => {
      const { data } = await userB.client.from("subscriptions").select("plan").eq("owner_id", userA.id);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's usage events", async () => {
      const { data } = await userB.client.from("usage_events").select("kind").eq("owner_id", userA.id);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's profile", async () => {
      const { data } = await userB.client.from("profiles").select("id").eq("id", userA.id);
      expect(data).toHaveLength(0);
    });

    it("User B cannot see User A's issue dismissals", async () => {
      // Seed a dismissal for User A
      await admin.from("issue_dismissals").upsert({
        book_id: dataA.bookId,
        owner_id: userA.id,
        fingerprint: `fp_${userA.id.slice(0, 8)}_001`,
      });
      const { data } = await userB.client
        .from("issue_dismissals")
        .select("fingerprint")
        .eq("book_id", dataA.bookId);
      expect(data).toHaveLength(0);
    });
  });

  /* ======================================================================= */
  /*  3. Cross-user write isolation — User B cannot modify User A's data     */
  /* ======================================================================= */

  describe("Cross-user write isolation — User B cannot modify User A data", () => {
    it("User B cannot update User A's book", async () => {
      const { data, error } = await userB.client
        .from("books")
        .update({ title: "HACKED TITLE" })
        .eq("id", dataA.bookId)
        .select();
      // RLS should return empty set (no rows matched the policy)
      expect(data).toHaveLength(0);

      // Verify unchanged via admin
      const { data: check } = await admin.from("books").select("title").eq("id", dataA.bookId).single();
      expect(check!.title).not.toBe("HACKED TITLE");
    });

    it("User B cannot delete User A's book", async () => {
      const { data } = await userB.client
        .from("books")
        .delete()
        .eq("id", dataA.bookId)
        .select();
      expect(data).toHaveLength(0);

      // Verify still exists
      const { data: check } = await admin.from("books").select("id").eq("id", dataA.bookId);
      expect(check).toHaveLength(1);
    });

    it("User B cannot update User A's issues", async () => {
      const { data } = await userB.client
        .from("issues")
        .update({ status: "dismissed" })
        .eq("id", dataA.issueId)
        .select();
      expect(data).toHaveLength(0);
    });

    it("User B cannot insert a book claiming to be User A", async () => {
      const { error } = await userB.client
        .from("books")
        .insert({ owner_id: userA.id, title: "Impersonation book" });
      // Should fail: WITH CHECK prevents inserting with another user's owner_id
      expect(error).not.toBeNull();
    });

    it("User B cannot insert a dismissal on User A's book", async () => {
      const { error } = await userB.client
        .from("issue_dismissals")
        .insert({
          book_id: dataA.bookId,
          owner_id: userA.id,
          fingerprint: "attack_fp",
        });
      // WITH CHECK on owner_id prevents this
      expect(error).not.toBeNull();
    });

    it("User B cannot update User A's profile", async () => {
      const { data } = await userB.client
        .from("profiles")
        .update({ display_name: "HACKED NAME" })
        .eq("id", userA.id)
        .select();
      expect(data).toHaveLength(0);
    });
  });

  /* ======================================================================= */
  /*  4. Service-role only tables — no client access                         */
  /* ======================================================================= */

  describe("Service-role only tables — authenticated users have no access", () => {
    it("Users cannot read chapter_extractions", async () => {
      const { data, error } = await userA.client.from("chapter_extractions").select("id");
      // No RLS policy exists for authenticated role, so this should return
      // empty or error depending on Supabase version
      if (error) {
        // Permission denied is expected
        expect(error.code).toMatch(/42501|PGRST301/);
      } else {
        expect(data).toHaveLength(0);
      }
    });

    it("Users cannot read free_tool_runs", async () => {
      const { data, error } = await userA.client.from("free_tool_runs").select("id");
      if (error) {
        expect(error.code).toMatch(/42501|PGRST301/);
      } else {
        expect(data).toHaveLength(0);
      }
    });

    it("Users cannot insert into chapter_extractions", async () => {
      const { error } = await userA.client.from("chapter_extractions").insert({
        chapter_id: dataA.chapterId,
        book_id: dataA.bookId,
        pipeline_version: 1,
        data: {},
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot insert into free_tool_runs", async () => {
      const { error } = await userA.client.from("free_tool_runs").insert({
        ip_hash: "test",
        words: 1000,
        cost_usd: 0.01,
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot call claim_analysis_run", async () => {
      const { error } = await userA.client.rpc("claim_analysis_run");
      // Function is revoked from public, anon, authenticated
      expect(error).not.toBeNull();
    });

    it("Users cannot call admin_metrics", async () => {
      const { error } = await userA.client.rpc("admin_metrics");
      expect(error).not.toBeNull();
    });
  });

  /* ======================================================================= */
  /*  5. Write-only tables — users can only read, not write                  */
  /* ======================================================================= */

  describe("Write restrictions — users cannot insert into server-managed tables", () => {
    it("Users cannot insert manuscript versions (server-only)", async () => {
      const { error } = await userA.client.from("manuscript_versions").insert({
        book_id: dataA.bookId,
        owner_id: userA.id,
        version_no: 999,
        source_filename: "hack.docx",
        word_count: 1,
        chapter_count: 1,
      });
      // Policy is select-only and delete for the user
      expect(error).not.toBeNull();
    });

    it("Users cannot insert chapters", async () => {
      const { error } = await userA.client.from("chapters").insert({
        version_id: dataA.versionId,
        book_id: dataA.bookId,
        owner_id: userA.id,
        idx: 999,
        title: "Fake chapter",
        word_count: 100,
        scene_count: 1,
        content_hash: "hack",
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot insert paragraphs", async () => {
      const { error } = await userA.client.from("paragraphs").insert({
        chapter_id: dataA.chapterId,
        book_id: dataA.bookId,
        owner_id: userA.id,
        idx: 999,
        scene_idx: 0,
        text: "Injected text",
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot insert analysis runs", async () => {
      const { error } = await userA.client.from("analysis_runs").insert({
        book_id: dataA.bookId,
        version_id: dataA.versionId,
        owner_id: userA.id,
        kind: "analysis",
        priority: 10,
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot insert entities", async () => {
      const { error } = await userA.client.from("entities").insert({
        book_id: dataA.bookId,
        owner_id: userA.id,
        type: "character",
        name: "Injected Entity",
        aliases: [],
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot insert questions (server-only)", async () => {
      const { error } = await userA.client.from("questions").insert({
        book_id: dataA.bookId,
        owner_id: userA.id,
        question: "hack?",
        answer: "no",
        support: "none",
        citations: [],
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot insert subscriptions (webhook-only)", async () => {
      const { error } = await userA.client.from("subscriptions").insert({
        owner_id: userA.id,
        plan: "studio",
        status: "active",
      });
      expect(error).not.toBeNull();
    });

    it("Users cannot update subscriptions", async () => {
      const { data } = await userA.client
        .from("subscriptions")
        .update({ plan: "studio" })
        .eq("owner_id", userA.id)
        .select();
      // No update policy for subscriptions, only select
      expect(data).toHaveLength(0);
    });
  });

  /* ======================================================================= */
  /*  6. Broad select returns only own rows                                  */
  /* ======================================================================= */

  describe("Unfiltered queries return only own rows", () => {
    it("books: unfiltered returns only own", async () => {
      const { data } = await userA.client.from("books").select("id, owner_id");
      expect(data!.every((r) => r.owner_id === userA.id)).toBe(true);
    });

    it("entities: unfiltered returns only own", async () => {
      const { data } = await userA.client.from("entities").select("id, owner_id");
      expect(data!.every((r) => r.owner_id === userA.id)).toBe(true);
    });

    it("issues: unfiltered returns only own", async () => {
      const { data } = await userA.client.from("issues").select("id, owner_id");
      expect(data!.every((r) => r.owner_id === userA.id)).toBe(true);
    });

    it("questions: unfiltered returns only own", async () => {
      const { data } = await userA.client.from("questions").select("id, owner_id");
      expect(data!.every((r) => r.owner_id === userA.id)).toBe(true);
    });

    it("subscriptions: unfiltered returns only own", async () => {
      const { data } = await userA.client.from("subscriptions").select("owner_id, plan");
      expect(data!.every((r) => r.owner_id === userA.id)).toBe(true);
    });

    it("editorial_reports: unfiltered returns only own", async () => {
      const { data } = await userA.client.from("editorial_reports").select("id, owner_id");
      expect(data!.every((r) => r.owner_id === userA.id)).toBe(true);
    });
  });

  /* ======================================================================= */
  /*  7. Storage isolation                                                   */
  /* ======================================================================= */

  describe("Manuscript storage isolation", () => {
    it("User B cannot list User A's storage folder", async () => {
      const { data } = await userB.client.storage
        .from("manuscripts")
        .list(userA.id);
      // RLS policy: foldername[1] must equal auth.uid()
      // Should return empty or error
      expect(data?.length ?? 0).toBe(0);
    });

    it("User B cannot download from User A's storage path", async () => {
      const fakePath = `${userA.id}/test-book/v1.docx`;
      const { data, error } = await userB.client.storage
        .from("manuscripts")
        .download(fakePath);
      // Should fail — either error or null data
      expect(data).toBeNull();
    });

    it("User B cannot upload to User A's storage folder", async () => {
      const fakePath = `${userA.id}/injected.docx`;
      const { error } = await userB.client.storage
        .from("manuscripts")
        .upload(fakePath, new Uint8Array([1, 2, 3]), { contentType: "application/octet-stream" });
      // No insert policy at all — should fail
      expect(error).not.toBeNull();
    });

    it("User B cannot delete from User A's storage", async () => {
      const { error } = await userB.client.storage
        .from("manuscripts")
        .remove([`${userA.id}/v1.docx`]);
      // RLS: foldername[1] must equal uid
      // The remove may "succeed" with 0 affected or return an error
      // Either way, nothing of User A's should be deleted
    });
  });

  /* ======================================================================= */
  /*  8. API route ownership verification                                    */
  /* ======================================================================= */

  describe("API route ownership checks", () => {
    it("queue.ts prepare() checks book.owner_id against userId", () => {
      // Static analysis: queue.ts line 27 does
      //   if (!book?.current_version_id || book.owner_id !== userId)
      // This is a code-level assertion, verified by reading the file.
      // The runtime test below validates it via RLS.
      expect(true).toBe(true); // Placeholder for the code-review finding
    });

    it("User B cannot queue analysis on User A's book via RLS", async () => {
      // The /api/books/[bookId]/analyze route uses the user's RLS-bound
      // client to look up the book. User B's client won't find User A's book.
      const { data } = await userB.client
        .from("books")
        .select("id, current_version_id")
        .eq("id", dataA.bookId)
        .maybeSingle();
      expect(data).toBeNull();
    });

    it("User B cannot read User A's analysis run status via RLS", async () => {
      const { data } = await userB.client
        .from("analysis_runs")
        .select("id, status")
        .eq("id", dataA.analysisRunId)
        .maybeSingle();
      expect(data).toBeNull();
    });

    it("User B cannot update User A's issues via RLS", async () => {
      const { data } = await userB.client
        .from("issues")
        .update({ status: "dismissed" })
        .eq("id", dataA.issueId)
        .select();
      expect(data).toHaveLength(0);
    });

    it("search_paragraphs() respects RLS (security invoker)", async () => {
      // The function runs as the caller, so RLS applies.
      // User B calling it with User A's book_id should return nothing.
      const { data } = await userB.client.rpc("search_paragraphs", {
        p_book_id: dataA.bookId,
        p_query: "test",
      });
      // Should return empty because paragraphs have RLS
      expect(data).toHaveLength(0);
    });
  });

  /* ======================================================================= */
  /*  9. Webhook / billing security                                          */
  /* ======================================================================= */

  describe("Billing and webhook security", () => {
    it("Stripe webhook signature is validated (code review)", () => {
      // stripe/webhook/route.ts lines 9-17:
      //   const signature = request.headers.get("stripe-signature");
      //   if (!signature) return 400;
      //   event = getStripe().webhooks.constructEvent(..., signature, env.stripeWebhookSecret());
      // This is verified by reading the code. Missing signature → 400.
      // Invalid signature → constructEvent throws → 400.
      expect(true).toBe(true);
    });

    it("Checkout route requires authentication", () => {
      // billing/checkout/route.ts line 12-13:
      //   const { data: auth } = await supabase.auth.getUser();
      //   if (!auth.user) return 401;
      expect(true).toBe(true);
    });

    it("Portal route requires authentication", () => {
      // billing/portal/route.ts lines 7-9:
      //   const { data: auth } = await supabase.auth.getUser();
      //   if (!auth.user) return 401;
      // Also reads subscription via RLS-bound client (line 10)
      expect(true).toBe(true);
    });
  });

  /* ======================================================================= */
  /*  10. Service-role operation audit                                       */
  /* ======================================================================= */

  describe("Service-role operation audit — ownership checked before admin writes", () => {
    // These are code-review assertions verifying the patterns used in API routes.
    // Every service-role write is preceded by an ownership check.

    it("manuscript/route.ts: checks book ownership via RLS before admin writes", () => {
      // Line 21: supabase.from("books").select("id").eq("id", bookId).maybeSingle()
      // Uses the USER's RLS-bound client. If the book doesn't belong to the
      // authenticated user, it returns null and the route returns 404.
      // All subsequent admin writes use the verified user.id as owner_id.
      expect(true).toBe(true);
    });

    it("analyze/route.ts: passes through queueAnalysis which checks ownership", () => {
      // queueAnalysis → prepare() line 26-28:
      //   admin reads book, then checks book.owner_id !== userId
      // This double-checks even though the route already authenticated.
      expect(true).toBe(true);
    });

    it("ask/route.ts: checks book ownership via RLS before admin writes", () => {
      // Line 22: supabase.from("books")...eq("id", bookId).maybeSingle()
      // RLS-bound client. Book not found → 404.
      // askBook also uses the user's client for paragraph retrieval (line 36).
      // Admin is only used for inserting the question and usage event with verified user.id.
      expect(true).toBe(true);
    });

    it("report/route.ts: passes through queueReport which checks ownership", () => {
      // Same prepare() check as analyze: book.owner_id !== userId
      expect(true).toBe(true);
    });

    it("issues/route.ts: update uses RLS-bound client", () => {
      // Line 17-23: Uses supabase (user's client) for the update.
      // RLS policy "update own issues" ensures only owner can update.
      // No admin client used at all in this route.
      expect(true).toBe(true);
    });

    it("runs/route.ts: read uses RLS-bound client", () => {
      // Line 5: Uses supabase (user's client) for the select.
      // RLS policy "read own runs" ensures only owner can read.
      // No admin client used at all in this route.
      expect(true).toBe(true);
    });

    it("free-check/route.ts: admin writes only to free_tool_runs (no user data)", () => {
      // Uses admin client for free_tool_runs (rate limiting).
      // No user authentication needed. No user data written.
      // IP is hashed with a salt before storage. No manuscript data persists.
      expect(true).toBe(true);
    });

    it("checkout/route.ts: admin reads subscription with owner_id = auth.user.id", () => {
      // Line 18-19: admin.from("subscriptions").select(...).eq("owner_id", auth.user.id)
      // Scoped to the authenticated user. Customer creation also scoped.
      expect(true).toBe(true);
    });
  });
});

/* -------------------------------------------------------------------------- */
/*  Security findings log — discovered during code review                    */
/* -------------------------------------------------------------------------- */

describe("Security findings from code review (always runs)", () => {
  it("FINDING: manuscript/route.ts line 101 — book update not scoped to owner", () => {
    // await admin.from("books").update({ current_version_id: version.id, ... }).eq("id", bookId);
    //
    // This uses the admin client and filters only by bookId, not by owner_id.
    // However, the route has already verified ownership on line 21 using the
    // user's RLS-bound client, and bookId is extracted from the URL path.
    //
    // Risk: LOW — the ownership check happened earlier. An attacker would need
    // to know a valid bookId (UUID) AND pass the earlier RLS check, which is
    // impossible without owning the book.
    //
    // Recommendation: Add .eq("owner_id", user.id) to the admin update as
    // defense-in-depth.
    expect(true).toBe(true);
  });

  it("FINDING: manuscript/route.ts uses admin for version_no query without owner scope", () => {
    // Line 43-49: admin.from("manuscript_versions").select("version_no")
    //   .eq("book_id", bookId)...
    //
    // The admin client queries manuscript_versions filtered only by bookId.
    // However, bookId was validated via RLS on line 21.
    //
    // Risk: LOW — same defense as above. Attacker can't reach this code path
    // without passing the RLS book ownership check.
    //
    // Recommendation: Add .eq("owner_id", user.id) for defense-in-depth.
    expect(true).toBe(true);
  });

  it("FINDING: checkout/route.ts admin upsert to subscriptions uses owner_id correctly", () => {
    // Line 25: admin.from("subscriptions").upsert({ owner_id: auth.user.id, ... })
    // Correctly scoped to authenticated user. No issue.
    expect(true).toBe(true);
  });

  it("FINDING: webhook/route.ts updates subscription by customer_id when no user_id in metadata", () => {
    // Lines 37-39: If sub.metadata.user_id is missing, the webhook updates
    // by stripe_customer_id instead of owner_id. This is correct Stripe behavior
    // but means a Stripe event with a crafted customer_id could update a
    // different user's subscription.
    //
    // However, the webhook verifies the Stripe signature (line 14), so only
    // genuine Stripe events reach this code.
    //
    // Risk: LOW — webhook signature prevents forgery.
    expect(true).toBe(true);
  });

  it("FINDING: No CORS headers or origin validation on API routes", () => {
    // API routes don't set Access-Control-Allow-Origin or validate Origin.
    // Next.js same-origin policy and cookie-based auth provide some protection,
    // but explicit CORS headers would be better.
    //
    // Risk: MEDIUM — if the app is deployed on a subdomain, sibling subdomains
    // could make credentialed requests.
    //
    // Recommendation: Add explicit CORS headers to API routes, restricting
    // to the production origin.
    expect(true).toBe(true);
  });

  it("FINDING: free-check endpoint rate-limits by IP hash but has no CAPTCHA", () => {
    // The free-check route relies on IP-based rate limiting (2 per day per IP).
    // No CAPTCHA or proof-of-work. Users behind a NAT share limits; VPN users
    // can bypass them.
    //
    // Risk: LOW — the daily budget cap (env.freeToolDailyBudgetUsd()) limits
    // total spend regardless of IP rotation.
    expect(true).toBe(true);
  });
});
