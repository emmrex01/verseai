# Security Headers — Technical Reference

**Stage 4.1 · Milestone 2 · Branch: `milestone-2/github-hardening`**

---

## Overview

Verse applies security headers in two places:

1. **`next.config.ts` — non-CSP security headers** applied to every response by Next.js (X-Content-Type-Options, X-Frame-Options, Referrer-Policy, HSTS, Permissions-Policy, X-Powered-By suppression).
2. **`src/proxy.ts` — CSP headers** applied per-request with the correct strategy for each route type.

**CSP is emitted exclusively from `proxy.ts`** — not from `next.config.ts`. This avoids header duplication: when browsers receive multiple CSP headers, they enforce the **intersection** (most restrictive combination), which could break pages if policies differ.

### CSP Strategy: Static vs Dynamic Pages

| Route type | Examples | Rendering | CSP strategy |
|---|---|---|---|
| **Dynamic** (ƒ) | `/app/*`, `/auth/*` | Server-rendered on each request | Nonce-based (`'nonce-{n}' 'strict-dynamic'`) |
| **Static** (○) | `/`, `/login`, `/signup`, `/pricing`, `/privacy`, `/terms`, `/tools/*` | Pre-built at `next build` | Static (`'unsafe-inline'`, no nonce) |
| **API** | `/api/*` | JSON responses | No CSP |

**Why static pages cannot use nonces:** Static pages are generated at build time. Their HTML is frozen — the `<script>` tags do not contain `nonce="..."` attributes because there is no server-side rendering pass to inject them. If the CSP header contained a nonce, it would not match any script in the HTML. Under enforcement, the browser would block all scripts.

**Why not force all pages to dynamic rendering?** Static generation provides CDN caching and faster TTFB for marketing pages. These pages contain no user data or sensitive operations. The trade-off — `'unsafe-inline'` on marketing pages vs nonce-based on the app — is the correct one for this application.

---

## Headers Implemented

### X-Content-Type-Options: nosniff

**Source:** `next.config.ts`
**Purpose:** Prevents browsers from MIME-sniffing a response away from the declared `Content-Type`. Without this, a browser might interpret a JSON response as HTML and execute embedded scripts.

### X-Frame-Options: DENY

**Source:** `next.config.ts`
**Purpose:** Prevents the page from being embedded in `<iframe>`, `<frame>`, `<embed>`, or `<object>` elements. Mitigates clickjacking attacks where an attacker overlays the Verse UI with a transparent iframe to trick users into clicking hidden elements.
**Note:** Also enforced by CSP `frame-ancestors 'none'` for modern browsers. X-Frame-Options covers legacy browsers (IE 11, older Edge).

### Referrer-Policy: strict-origin-when-cross-origin

**Source:** `next.config.ts`
**Purpose:** Controls what information is sent in the `Referer` header. For cross-origin requests, only the origin (scheme + host) is sent — never the full URL path. This prevents leaking book IDs, user paths, or query parameters to external services.
**Decision:** `strict-origin-when-cross-origin` is the browser default and strikes the right balance — same-origin navigation keeps the full path (useful for analytics), while cross-origin requests strip it.

### Strict-Transport-Security: max-age=63072000

**Source:** `next.config.ts` (production only, skipped in dev)
**Purpose:** Instructs browsers to only connect via HTTPS for two years.
**`includeSubDomains` intentionally omitted:** The production domain strategy has not been confirmed. If subdomains are added that do not yet support HTTPS, `includeSubDomains` would break them. Add it once all subdomains are verified to use HTTPS exclusively.
**`preload` NOT set:** Requires submission to the [HSTS preload list](https://hstspreload.org/) and should only be done when the production domain is confirmed to be HTTPS-only.
**Dev behavior:** Skipped in development to avoid localhost HTTPS issues.

### Permissions-Policy

**Source:** `next.config.ts`
**Purpose:** Restricts access to browser features that Verse does not use. Currently denied: camera, microphone, geolocation, payment, USB, magnetometer, gyroscope, accelerometer.
**Note:** This header replaces the deprecated `Feature-Policy` and is supported by all modern browsers.

### X-Powered-By (disabled)

**Source:** `next.config.ts` → `poweredByHeader: false`
**Purpose:** Suppresses the `X-Powered-By: Next.js` header that Next.js adds by default. Disclosing the framework gives attackers information about which vulnerabilities to try.

---

## Content Security Policy

### Dynamic pages — nonce-based CSP

**Source:** `src/proxy.ts` via `buildNonceCspHeader()` in `src/lib/api/security-headers.ts`
**Mode:** `Content-Security-Policy-Report-Only` during initial rollout
**Applies to:** `/app/*`, `/auth/*` (server-rendered on each request)

| Directive | Value | Rationale |
|---|---|---|
| `default-src` | `'self'` | Only load resources from same origin by default |
| `script-src` | `'self' 'nonce-{n}' 'strict-dynamic' 'unsafe-inline'` | Nonce-authorised scripts only. `'strict-dynamic'` allows code-split chunks loaded by nonce'd scripts. `'unsafe-inline'` is ignored by modern browsers when a nonce is present — kept as fallback for legacy browsers |
| `style-src` | `'self' 'nonce-{n}' 'unsafe-inline'` | Same pattern as script-src |
| `img-src` | `'self' blob: data:` | Self-hosted images. `blob:` and `data:` for dynamically generated images |
| `font-src` | `'self'` | Self-hosted via `next/font/local` (.woff2 files) |
| `connect-src` | `'self' https://*.supabase.co wss://*.supabase.co` | Same-origin API calls + Supabase browser client (REST and Realtime) |
| `object-src` | `'none'` | No Flash, Java applets, or other plugin content |
| `base-uri` | `'self'` | Prevent `<base>` tag injection |
| `form-action` | `'self'` | Forms can only submit to same origin |
| `frame-ancestors` | `'none'` | Cannot be embedded (clickjacking) |
| `frame-src` | `'none'` | Cannot embed other sites |
| `upgrade-insecure-requests` | (production only) | Auto-upgrade HTTP to HTTPS |

#### How nonces work

1. `proxy.ts` generates a random nonce via `crypto.randomUUID()` → base64
2. The nonce is set in the `x-nonce` request header
3. Next.js 16 automatically reads this header and injects `nonce="..."` on:
   - Framework scripts (React, Next.js runtime)
   - Page-specific JavaScript bundles
   - Inline styles and scripts generated by Next.js
4. The proxy sets the CSP response header containing the matching nonce
5. The browser only executes scripts/styles whose nonce attribute matches

### Static pages — unsafe-inline CSP

**Source:** `src/proxy.ts` via `buildStaticCspHeader()` in `src/lib/api/security-headers.ts`
**Mode:** `Content-Security-Policy-Report-Only` during initial rollout
**Applies to:** `/`, `/login`, `/signup`, `/pricing`, `/privacy`, `/terms`, `/tools/*`

Same directives as the nonce-based policy except:
- `script-src`: `'self' 'unsafe-inline'` (no nonce, no `'strict-dynamic'`)
- `style-src`: `'self' 'unsafe-inline'` (no nonce)

This is weaker than the nonce-based policy but correct for pre-built HTML. All restrictive directives (`object-src`, `frame-ancestors`, etc.) are identical.

#### Why `'unsafe-eval'` in development only

React uses `eval()` in development for enhanced error overlay information (reconstructing server-side error stacks in the browser). It is not used in production. Per the Next.js 16 CSP documentation, this is expected behavior.

### JSON-LD scripts

The `<script type="application/ld+json">` tags on marketing pages use `dangerouslySetInnerHTML` via the `jsonLd()` helper. These are **not affected by CSP `script-src`** because `type="application/ld+json"` is a data block, not executable JavaScript. The browser does not attempt to execute JSON-LD content.

---

## CSP Enforcement Rollout Plan

The CSP is currently deployed in **report-only** mode. Violations are logged in the browser's DevTools console but resources are not blocked.

### Steps to enforce

1. **Monitor:** Deploy with `Content-Security-Policy-Report-Only` and monitor browser console logs during testing for any reported violations.
2. **Fix violations:** If any legitimate resources are blocked, add them to the appropriate CSP directive.
3. **Consider reporting endpoint:** Optionally add `report-uri` or `report-to` directive to collect violations server-side (requires a reporting endpoint or third-party service like report-uri.com).
4. **Enforce nonce-based CSP first:** Change `CSP_HEADER_NAME` in `src/lib/api/security-headers.ts` from `"Content-Security-Policy-Report-Only"` to `"Content-Security-Policy"`. This enforces both strategies simultaneously.
5. **Verify:** Test all application flows after enforcement — login, manuscript upload, analysis, billing checkout, plus marketing page navigation.

### Known considerations for enforcement

- **Stripe Checkout:** When the user is redirected to `checkout.stripe.com`, that page is a full navigation (not an iframe), so CSP does not restrict it. The redirect back to Verse is covered by the existing CSP. No changes needed.
- **Supabase Auth:** OAuth flows redirect to external providers (e.g. Google), which is also full navigation. CSP does not restrict navigation targets by default. No changes needed.
- **Future third-party scripts:** If analytics, error tracking, or other third-party scripts are added, their domains must be added to `script-src` and `connect-src`. On dynamic pages, use the nonce pattern — pass the nonce to `<Script nonce={nonce}>` — rather than allowlisting domains where possible.

---

## Hosting Platform Considerations

Hosting platforms (Vercel, Netlify, Cloudflare Pages) may add their own security headers. These headers from `next.config.ts` and `proxy.ts` are application-level and may be overridden or supplemented by the platform.

Before deployment, verify:
1. The platform is not stripping or duplicating these headers.
2. If the platform adds its own HSTS, the values are compatible.
3. If the platform adds its own CSP, it doesn't conflict with ours (critical — a second CSP header would enforce the intersection).

---

## Remaining Limitations

1. **CSP is report-only** — not yet enforced. See rollout plan above.
2. **No `report-uri` / `report-to`** — violations are only visible in browser DevTools, not collected server-side. Consider adding a reporting endpoint in production.
3. **HSTS `preload` not set** — requires manual submission to the preload list after confirming the production domain is HTTPS-only.
4. **HSTS `includeSubDomains` not set** — intentionally omitted until subdomain strategy is confirmed. Add when all subdomains are verified HTTPS-only.
5. **Static pages use `'unsafe-inline'`** — this is inherent to static generation. These pages contain no user data or sensitive operations, so the risk is minimal. Future enhancement: consider Next.js experimental SRI (Subresource Integrity) which provides hash-based CSP that works with static pages.
