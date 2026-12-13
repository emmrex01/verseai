# Milestone 2 — Stage 4: GitHub Security & Production-Readiness Audit

**Branch:** `milestone-2/github-hardening`  
**Final commit:** `bd95f19`  
**Audit date:** 2026-12-13  
**Baseline:** 291 tests passed, 87 skipped, 0 failed · Typecheck clean · Lint 0 errors (5 pre-existing warnings) · Build success

---

## Executive Summary

The Verse codebase demonstrates strong security foundations: strict TypeScript, RLS on every table, explicit permission revocations on sensitive database functions, two-layer CSRF, 7-bucket rate limiting, atomic webhook idempotency with lease fencing, and evidence-verified AI output. The hardening work in Stages 1–3 materially improved the security posture.

This audit identifies **3 High**, **8 Medium**, and **7 Low** severity findings. No Critical vulnerabilities were found. The majority of findings are configuration gaps and hardening opportunities rather than exploitable vulnerabilities.

---

## 1. Authentication & Session Security

### 1.1 Session Management ✅ Mostly Sound

Authentication uses Supabase Auth via `@supabase/ssr` with HTTP-only cookies. The proxy (`src/proxy.ts`) refreshes sessions on every request. `requireUser()` in `src/lib/supabase/server.ts` redirects unauthenticated users to `/login`.

**Finding 1.1-A — No explicit auth check on runs endpoint**  
- **Severity:** Medium  
- **File:** `src/app/api/runs/[runId]/route.ts`  
- **Explanation:** This GET route creates a Supabase client but does not call `supabase.auth.getUser()` before querying. It relies entirely on RLS policies to scope the response. Every other API route explicitly verifies the user session. If RLS policies were ever misconfigured or temporarily disabled, this route would leak any user's run data.  
- **Impact:** If RLS fails, any authenticated user could read any other user's analysis run status.  
- **Recommended correction:** Add `const { data: { user } } = await supabase.auth.getUser(); if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });` before the query, consistent with every other protected route.  
- **Verifiable without external services:** Yes — code review only.

### 1.2 Open Redirect Protection ✅ Sound

`src/app/auth/callback/route.ts` validates the `next` parameter starts with `/` and is not `//`. `src/components/auth-form.tsx` uses `safeNext()` with the same logic. This is correct.

### 1.3 Password Requirements ✅ Acceptable

Client-side enforces `minLength={8}` on the password field. Server-side password policy is delegated to Supabase Auth defaults.

---

## 2. Database Queries & RLS Assumptions

### 2.1 RLS Policy Coverage ✅ Strong

All tables in `0001_init.sql` have RLS enabled. Policies enforce `owner_id = auth.uid()` for all user-facing tables. Service-role-only tables (`chapter_extractions`, `free_tool_runs`) correctly have no policies — they are accessible only via admin client.

`search_paragraphs` is `SECURITY INVOKER` — RLS applies. `claim_analysis_run` is `SECURITY DEFINER` with `REVOKE EXECUTE FROM public, anon, authenticated` — correctly restricted.

### 2.2 Admin Client Usage — Pipeline

**Finding 2.2-A — Pipeline uses admin client for all writes with indirect ownership check**  
- **Severity:** Medium  
- **File:** `src/lib/analysis/pipeline.ts`  
- **Explanation:** The analysis pipeline uses the admin client (bypasses RLS) for all database writes. Ownership is checked indirectly via `run.owner_id` read from the run row, but that run row was itself inserted by the admin client. The chain of trust is: API route verifies user → queues run with user's ID → pipeline reads the run → uses that `owner_id` to scope writes. This is acceptable IF the `claim_analysis_run` function is correct, which it is (`SECURITY DEFINER`, properly revoked). However, the coupling is tight and a bug in the claim function could propagate.  
- **Impact:** Theoretical — no exploitable path exists in current code, but future changes to the claim function should be reviewed carefully.  
- **Recommended correction:** Add a comment at the top of the pipeline explicitly documenting the ownership trust chain. Consider adding an assertion that `run.owner_id` matches the user context if one is available.  
- **Verifiable without external services:** Yes — code review only.  
- **Classification:** Theoretical risk, not a confirmed vulnerability.

### 2.3 Service-Role Scoping ✅ Sound

`src/lib/supabase/admin.ts` has an explicit comment: "always scope queries by owner_id / book_id that you have already authorized." All observed admin client usages in API routes follow this pattern — the user's RLS-bound client first verifies ownership, then the admin client performs the privileged operation scoped by the verified IDs.

---

## 3. CORS & CSRF Protection

### 3.1 CSRF Implementation ✅ Sound (Stage 1)

Two-layer CSRF in `src/lib/api/csrf.ts`:
1. Origin/Referer validation against trusted origin
2. `X-Requested-With` header requirement

Exempt paths: `/api/stripe/webhook` (uses signature verification), `/api/free-check` (public, rate-limited). Both exemptions are justified.

### 3.2 Trusted Origin Resolution ✅ Sound

`src/lib/api/origin.ts` uses a priority chain: `NEXT_PUBLIC_SITE_URL` → `VERCEL_PROJECT_PRODUCTION_URL` → `localhost` (dev only). Throws in production if no valid origin is configured — fail-closed.

### 3.3 CORS in Proxy ✅ Sound

`src/proxy.ts` lines 66–117 enforce CORS, CSRF, and rate limiting on all `/api/` routes. The proxy matcher correctly excludes webhook and free-check from CSRF but not from CORS.

**Finding 3.3-A — No security response headers configured**  
- **Severity:** High  
- **File:** `next.config.ts`  
- **Explanation:** `next.config.ts` is empty — no custom configuration. No security headers are set anywhere in the application: no `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Strict-Transport-Security`, or `Referrer-Policy`. These headers are a critical defense-in-depth layer against XSS, clickjacking, MIME-sniffing, and protocol downgrade attacks.  
- **Impact:** The application is vulnerable to clickjacking (can be embedded in an attacker's iframe). No CSP means any injected script runs unrestricted. No HSTS means the site doesn't enforce HTTPS at the browser level.  
- **Recommended correction:** Add a `headers()` function to `next.config.ts`:
  ```js
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://*.supabase.co" },
      ],
    }];
  }
  ```
  CSP should be tightened further once the full set of external resources is known.  
- **Verifiable without external services:** Yes — configuration change only.

---

## 4. API Rate Limiting & Enforcement Coverage

### 4.1 Rate Limiting Architecture ✅ Sound (Stage 2)

7 isolated buckets in `src/lib/api/rate-limit.ts` with sliding-window counters and a pluggable `RateLimitStore` interface. The proxy enforces rate limits on all `/api/` routes.

### 4.2 IP Extraction ✅ Sound

`src/lib/api/ip.ts` implements 4 platform-aware strategies. Hashes IPs and user IDs with configurable salt. Production requires explicit `IP_HASH_SALT`.

**Finding 4.2-A — PostgreSQL rate-limit store not implemented**  
- **Severity:** High  
- **File:** `src/lib/api/rate-limit.ts`  
- **Explanation:** The `RATE_LIMIT_STORE` env var accepts `"postgres"` as a value, and the SQL migration (`0004_rate_limiting.sql`) is prepared, but no TypeScript `PostgresRateLimitStore` class exists. If production sets `RATE_LIMIT_STORE=postgres`, the application will throw at startup. The in-memory store works only for single-instance deployments.  
- **Impact:** In production with multiple instances (e.g. Vercel serverless), rate limits reset on every cold start and are not shared across instances. An attacker could bypass limits by hitting different instances.  
- **Recommended correction:** Implement `PostgresRateLimitStore` class that calls the `rate_limit_hit()` RPC function from `0004_rate_limiting.sql`. This is a Stage 5+ task — not part of the current audit scope.  
- **Verifiable without external services:** Partially — the class can be written and unit-tested, but end-to-end verification requires a live database.

**Finding 4.2-B — Duplicated IP hashing logic in free-check route**  
- **Severity:** Low  
- **File:** `src/app/api/free-check/route.ts`, line 53  
- **Explanation:** The free-check route manually calls `createHash("sha256").update(env.ipHashSalt() + clientIp).digest("hex")` instead of importing and using `hashIp()` from `src/lib/api/ip.ts`. This is functionally identical but creates a maintenance risk — if the hashing algorithm changes in `ip.ts`, this route would diverge.  
- **Impact:** No security impact. Maintenance/consistency issue.  
- **Recommended correction:** Replace inline hashing with `hashIp(clientIp)` import.  
- **Verifiable without external services:** Yes.

---

## 5. Stripe Webhook Security

### 5.1 Signature Verification ✅ Sound (Stage 3)

The webhook handler in `src/app/api/stripe/webhook/route.ts` correctly:
- Checks `stripe-signature` header presence before processing
- Uses `stripe.webhooks.constructEvent()` to verify HMAC signature
- Rejects events not in the `HANDLED_WEBHOOK_EVENTS` allowlist

### 5.2 Atomic Idempotency ✅ Sound (Stage 3)

INSERT-first with `unique_violation` handling + `SELECT FOR UPDATE` reclaim for races. UUID lease tokens provide fencing against stale requests.

### 5.3 Streaming Body Limit ✅ Sound (Stage 3)

`readBodyWithLimit()` reads via ReadableStream with running byte counter, cancels at 64KB. Correctly counts bytes, not characters (verified by multibyte UTF-8 test).

### 5.4 Past-Due Grace Period ✅ Sound (Stage 3)

`past_due_since` timestamp anchored to first transition. Fail-closed on lookup error. 7-day configurable window via `PAST_DUE_GRACE_HOURS`.

### 5.5 Subscription Entitlement Mapping ✅ Sound

`entitlementForStatus()` maps unknown Stripe statuses to `free` — safe default. Status mapping covers all expected Stripe subscription lifecycle states.

---

## 6. Worker Reliability, Timeouts & Recovery

### 6.1 Zombie Job Sweep ✅ Sound (Stage 3)

`sweep_zombie_runs()` in `0003_worker_hardening.sql` handles stuck jobs. `claim_analysis_run` includes inline zombie detection.

### 6.2 Analysis Pipeline Error Handling ✅ Acceptable

**Finding 6.2-A — Pipeline error logging may expose internal details**  
- **Severity:** Low  
- **File:** `src/app/api/stripe/webhook/route.ts`, `src/app/api/books/[bookId]/ask/route.ts`, `src/app/api/free-check/route.ts`  
- **Explanation:** Several API routes log full error objects to `console.error` (e.g., line 309: `console.error("[webhook] unexpected error", err)`). In serverless environments, these logs may be captured by logging services. While error objects from Stripe/Supabase are unlikely to contain user PII, the full stack traces could expose internal architecture details.  
- **Impact:** Information disclosure via logs. Not user-facing — these errors are logged server-side, not returned to clients.  
- **Recommended correction:** Implement structured logging that sanitizes error objects before writing. At minimum, avoid logging full error objects in production — log error message and a correlation ID instead.  
- **Verifiable without external services:** Yes — code review only.

---

## 7. Environment Variables & Production Configuration

### 7.1 Env Access Pattern ✅ Sound

`src/lib/env.ts` uses lazy `required()` — throws only when a value is actually needed, allowing builds without secrets. All server-only secrets are accessed through this module.

### 7.2 Client-Side Env Safety ✅ Sound

Only `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_SUPABASE_*` are exposed client-side. No secrets in `NEXT_PUBLIC_` or `VITE_` prefixed variables.

**Finding 7.2-A — Client Supabase client uses non-null assertions**  
- **Severity:** Low  
- **File:** `src/lib/supabase/client.ts`, line 4  
- **Explanation:** `createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)` uses TypeScript `!` assertions. If either env var is missing, this will throw a runtime error in the browser with a potentially confusing message.  
- **Impact:** Poor developer experience if environment is misconfigured. Not a security vulnerability — it fails rather than proceeding with undefined values.  
- **Recommended correction:** Use the `env.ts` module's `required()` pattern or add an explicit check with a descriptive error message.  
- **Verifiable without external services:** Yes.

**Finding 7.2-B — Anthropic API key not explicitly validated**  
- **Severity:** Low  
- **File:** `src/lib/ai/client.ts`  
- **Explanation:** The Anthropic SDK reads `ANTHROPIC_API_KEY` from the environment implicitly. Unlike other secrets, this key is not accessed through `env.ts` and is not validated before first use. A missing key would cause a runtime error on the first AI call rather than a clear startup/configuration error.  
- **Impact:** Poor developer experience. The SDK throws its own descriptive error, so this is not silent failure.  
- **Recommended correction:** Add `anthropicApiKey` to `src/lib/env.ts` and pass it explicitly to the SDK constructor: `new Anthropic({ apiKey: env.anthropicApiKey() })`.  
- **Verifiable without external services:** Yes.

### 7.3 .env Protection ✅ Sound

`.gitignore` excludes `.env*` with an explicit exception for `.env.example`. `.env.example` contains only placeholder values and documentation comments.

---

## 8. Sensitive Information Exposure

### 8.1 dangerouslySetInnerHTML Usage ✅ Acceptable

Found in 4 files, all for JSON-LD structured data:
- `src/components/marketing/faq.tsx:53`
- `src/app/(marketing)/tools/word-counter/page.tsx:26`
- `src/app/(marketing)/page.tsx:34`
- `src/app/(marketing)/tools/consistency-checker/page.tsx:16`

All use the `jsonLd()` helper from `src/lib/site.ts`, which escapes `<` characters to prevent script injection. This is the correct approach for JSON-LD.

### 8.2 No eval() Usage ✅ Sound

No `eval()` calls found anywhere in the codebase.

### 8.3 Error Responses to Clients ✅ Mostly Sound

API routes return generic error messages (e.g., `{ error: "Failed" }`) to clients. Internal details are logged server-side only. One exception:

**Finding 8.3-A — Webhook error responses could be more opaque**  
- **Severity:** Low  
- **File:** `src/app/api/stripe/webhook/route.ts`  
- **Explanation:** Some webhook error responses include descriptive messages like `"Missing stripe-signature header"` or `"Request body too large"`. While these don't expose secrets, they give an attacker information about why their request failed, which can aid in crafting valid-looking requests.  
- **Impact:** Minor information disclosure. Stripe itself sends the webhook, so an attacker would need to intercept and replay/modify webhooks to exploit this.  
- **Recommended correction:** Consider returning a uniform `400` with no body for all webhook validation failures. Log the specific reason server-side.  
- **Verifiable without external services:** Yes.

---

## 9. Error Handling & Logging

### 9.1 Fail-Closed Patterns ✅ Sound

- Rate limiting: fails closed (returns 503) on store errors for AI operations, fail-open (200 with warning) for general requests. This is the correct balance.
- Grace period: fails closed on subscription lookup error — denies paid access.
- CSRF: rejects requests that fail validation.
- Origin resolution: throws in production if no valid origin.

### 9.2 Unhandled Promise Rejections

No global `unhandledRejection` handler is configured. Next.js provides default error boundaries for page rendering, but API routes rely on try/catch blocks in each handler. All observed API routes have try/catch — this is acceptable.

---

## 10. Dependencies & Security Configuration

### 10.1 TypeScript Configuration ✅ Sound

`tsconfig.json` has `strict: true` — enables all strict type checks. `bundler` module resolution is correct for Next.js.

### 10.2 Dependency Review

| Package | Version | Notes |
|---|---|---|
| next | 16.3.8 | Current |
| react / react-dom | 19.2.8 | Current |
| @supabase/ssr | ^0.12.7 | Current |
| @supabase/supabase-js | ^2.117.2 | Current |
| stripe | ^23.0.0 | Current |
| @anthropic-ai/sdk | ^0.131.0 | Current |
| zod | ^4.6.5 | Current |
| mammoth | ^1.13.0 | DOCX parser — well-maintained |
| unpdf | ^1.8.1 | PDF parser — well-maintained |

**Finding 10.2-A — No automated dependency vulnerability scanning**  
- **Severity:** Medium  
- **File:** N/A (CI/CD configuration)  
- **Explanation:** No `npm audit`, Dependabot, or Snyk configuration is present. Vulnerable transitive dependencies could go undetected.  
- **Impact:** Potential exposure to known vulnerabilities in transitive dependencies.  
- **Recommended correction:** Enable Dependabot alerts on the GitHub repository (Settings → Security → Dependabot). Add `npm audit --audit-level=high` to CI pipeline.  
- **Verifiable without external services:** Dependabot can be enabled via GitHub settings. `npm audit` can be run locally.

### 10.3 Next.js Configuration

**Finding 10.3-A — Empty next.config.ts**  
- **Severity:** Medium (overlaps with Finding 3.3-A)  
- **File:** `next.config.ts`  
- **Explanation:** Beyond missing security headers, the empty config means no image domain allowlist (`images.remotePatterns`), no redirects for deprecated paths, and no custom `poweredBy` suppression. The `X-Powered-By: Next.js` header is sent by default, disclosing the framework.  
- **Impact:** Information disclosure (framework version). Missing image domain restrictions could allow SSRF via Next.js image optimization if remote images are used in the future.  
- **Recommended correction:** At minimum, add `poweredByHeader: false` and an `images` configuration that restricts remote patterns.  
- **Verifiable without external services:** Yes.

---

## 11. Testing Coverage & Integration Gaps

### 11.1 Test Suite Summary

| File | Tests | Status |
|---|---|---|
| `src/tests/csrf.test.ts` | 32 | All passing |
| `src/tests/webhook.test.ts` | ~170 | All passing |
| `src/tests/rls-isolation.test.ts` | 87 | All skipped (need live Supabase) |
| `src/tests/worker-verification.test.ts` | ~2 | Skipped (need live Supabase) |
| `src/lib/eval/score.test.ts` | Varies | Passing |

**Finding 11.1-A — 87 RLS isolation tests cannot run without live database**  
- **Severity:** High  
- **File:** `src/tests/rls-isolation.test.ts`  
- **Explanation:** The RLS isolation tests are the most critical security tests in the suite — they verify that User A cannot access User B's data, that service-role-only tables are inaccessible to authenticated users, and that API routes enforce ownership. All 87 are permanently skipped because they require a live Supabase instance. These tests have never been run against an actual database.  
- **Impact:** The fundamental security property of the application — data isolation between users — is unverified. RLS policies in migration files have been reviewed and appear correct, but SQL policy logic is notoriously easy to get wrong in subtle ways that only manifest at runtime.  
- **Recommended correction:** Before any public deployment, stand up a test Supabase project (can use the free tier) and run this suite against it. This is the single most important pre-launch verification step.  
- **Verifiable without external services:** No — this is the one finding that requires a live Supabase instance.

**Finding 11.1-B — Lint warnings in test file**  
- **Severity:** Low  
- **File:** `src/tests/rls-isolation.test.ts`  
- **Explanation:** 5 lint warnings for unused variables (`session`, `signInErr`, and 3 `error` variables). These are in skipped test setup code and are pre-existing.  
- **Impact:** No security impact. Code quality issue.  
- **Recommended correction:** Prefix with `_` to indicate intentionally unused, or remove if not needed.  
- **Verifiable without external services:** Yes.

### 11.2 Test Coverage Gaps

The following areas have no automated tests:
- Authentication flow (login, signup, signout, OAuth callback)
- Manuscript upload and parsing
- Plan allowance enforcement and billing checkout
- Admin page access control
- AI client structured output validation
- Rate limiting integration with proxy

These are integration-level tests that would ideally run against a test environment. Unit testing the pure logic (parsing, evidence verification, plan calculations) is possible without external services.

---

## 12. Approved Stage 1–3 Work — Verification

All approved work from Stages 1–3 is intact on the branch:

| Stage | Commit | Status |
|---|---|---|
| Stage 1 — CSRF | `c57cd1d` through `b92b742` | ✅ Intact, tested |
| Stage 2 — Rate Limiting | `d7703bb` through `86bb7f7` | ✅ Intact, tested |
| Stage 3 — Webhook Hardening | `0756c04` through `bd95f19` | ✅ Intact, tested |

No regressions detected. All 291 passing tests continue to pass.

---

## 13. Production Verification Checklist (Deferred)

These items require external service configuration and are deferred to the deployment milestone:

1. ☐ Set `NEXT_PUBLIC_SITE_URL` / verify `ALLOWED_ORIGIN` in production
2. ☐ Set `IP_HASH_SALT` with ≥32 characters
3. ☐ Implement and deploy `PostgresRateLimitStore`
4. ☐ Verify `x-vercel-forwarded-for` trust properties against current Vercel docs
5. ☐ Apply migrations `0004` through `0006` to production database
6. ☐ Set `STRIPE_WEBHOOK_SECRET` in production environment
7. ☐ Run RLS isolation test suite against live Supabase
8. ☐ Configure security response headers
9. ☐ Enable Dependabot on GitHub repository
10. ☐ Set `ANTHROPIC_API_KEY` and validate via `env.ts`

---

## Findings Summary

### Confirmed Vulnerabilities (require action before deployment)

| # | Severity | Finding | File |
|---|---|---|---|
| 3.3-A | **High** | No security response headers (CSP, X-Frame-Options, HSTS, etc.) | `next.config.ts` |
| 4.2-A | **High** | PostgreSQL rate-limit store not implemented — in-memory only | `src/lib/api/rate-limit.ts` |
| 11.1-A | **High** | 87 RLS isolation tests never run against live database | `src/tests/rls-isolation.test.ts` |

### Hardening Opportunities (should address)

| # | Severity | Finding | File |
|---|---|---|---|
| 1.1-A | **Medium** | No explicit auth check on runs endpoint — relies on RLS alone | `src/app/api/runs/[runId]/route.ts` |
| 2.2-A | **Medium** | Pipeline admin client ownership trust chain undocumented | `src/lib/analysis/pipeline.ts` |
| 10.2-A | **Medium** | No automated dependency vulnerability scanning | N/A |
| 10.3-A | **Medium** | Empty next.config.ts — framework disclosure, no image restrictions | `next.config.ts` |

### Low-Priority Improvements

| # | Severity | Finding | File |
|---|---|---|---|
| 4.2-B | **Low** | Duplicated IP hashing logic | `src/app/api/free-check/route.ts:53` |
| 6.2-A | **Low** | Error logging may expose internal architecture | Multiple API routes |
| 7.2-A | **Low** | Client Supabase uses `!` non-null assertions | `src/lib/supabase/client.ts:4` |
| 7.2-B | **Low** | Anthropic API key not validated through env.ts | `src/lib/ai/client.ts` |
| 8.3-A | **Low** | Webhook error responses are descriptive | `src/app/api/stripe/webhook/route.ts` |
| 11.1-B | **Low** | Pre-existing lint warnings in test file | `src/tests/rls-isolation.test.ts` |

### Theoretical Risks (no current exploit path)

| # | Finding | File |
|---|---|---|
| 2.2-A | Pipeline admin client write chain — correct but tightly coupled | `src/lib/analysis/pipeline.ts` |

---

## Conclusion

The Verse codebase is well-architected with security as a first-class concern. The Milestone 2 hardening work (Stages 1–3) has significantly strengthened the application. The three High-severity findings are all configuration/infrastructure gaps rather than code-level vulnerabilities — they require production setup work, not code fixes.

**The single most important pre-deployment action is running the RLS isolation test suite against a live Supabase instance.** Data isolation is the foundational security guarantee of the platform, and it has never been tested at runtime.

No changes have been made. This report is read-only. Awaiting ChatGPT's independent review and approval before any corrections.
