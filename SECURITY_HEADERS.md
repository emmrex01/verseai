# Security Headers — Technical Reference

**Stage 4.1 · Milestone 2 · Branch: `milestone-2/github-hardening`**

---

## Overview

Verse applies security response headers in two layers:

1. **`next.config.ts` — static headers** applied to every response by Next.js
2. **`src/proxy.ts` — nonce-based CSP** applied per-request on routes the proxy covers

This two-layer approach ensures all routes receive baseline security headers, while proxy-covered routes get the stronger nonce-based CSP.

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

### Strict-Transport-Security: max-age=63072000; includeSubDomains

**Source:** `next.config.ts` (production only, skipped in dev)  
**Purpose:** Instructs browsers to only connect via HTTPS for two years. `includeSubDomains` extends this to all subdomains.  
**Limitation:** `preload` is NOT set because that requires submission to the [HSTS preload list](https://hstspreload.org/) and should only be done when the production domain is confirmed to be HTTPS-only. This is a manual step for the deployment milestone.  
**Dev behavior:** Skipped in development to avoid localhost HTTPS issues.

### Permissions-Policy

**Source:** `next.config.ts`  
**Purpose:** Restricts access to browser features that Verse does not use. Currently denied: camera, microphone, geolocation, payment, USB, magnetometer, gyroscope, accelerometer.  
**Note:** This header replaces the deprecated `Feature-Policy` and is supported by all modern browsers.

### X-Powered-By (disabled)

**Source:** `next.config.ts` → `poweredByHeader: false`  
**Purpose:** Suppresses the `X-Powered-By: Next.js` header that Next.js adds by default. Disclosing the framework gives attackers information about which vulnerabilities to try.

### Content-Security-Policy (nonce-based, report-only)

**Source:** `src/proxy.ts` via `src/lib/api/security-headers.ts`  
**Mode:** `Content-Security-Policy-Report-Only` during initial rollout  
**Purpose:** Controls which resources the browser is allowed to load. The nonce-based policy is the strongest practical CSP for this application.

#### CSP Directives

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

#### Why `'unsafe-eval'` in development only

React uses `eval()` in development for enhanced error overlay information (reconstructing server-side error stacks in the browser). It is not used in production. Per the Next.js 16 CSP documentation, this is expected behavior.

---

## Nonce Implementation

### How it works

1. `proxy.ts` generates a random nonce via `crypto.randomUUID()` → base64
2. The nonce is set in the `x-nonce` request header
3. Next.js 16 automatically reads this header and applies the nonce to:
   - Framework scripts (React, Next.js runtime)
   - Page-specific JavaScript bundles
   - Inline styles and scripts generated by Next.js
4. The proxy also sets the CSP response header containing the matching nonce
5. The browser only executes scripts/styles whose nonce attribute matches

### JSON-LD scripts

The `<script type="application/ld+json">` tags on marketing pages use `dangerouslySetInnerHTML` via the `jsonLd()` helper. These are **not affected by CSP `script-src`** because `type="application/ld+json"` is a data block, not executable JavaScript. The browser does not attempt to execute JSON-LD content.

---

## CSP Enforcement Rollout Plan

The CSP is currently deployed in **report-only** mode. This means violations are logged in the browser's DevTools console but resources are not blocked.

### Steps to enforce

1. **Monitor:** Deploy with `Content-Security-Policy-Report-Only` and monitor browser console logs during testing for any reported violations.
2. **Fix violations:** If any legitimate resources are blocked, add them to the appropriate CSP directive.
3. **Consider reporting endpoint:** Optionally add `report-uri` or `report-to` directive to collect violations server-side (requires a reporting endpoint or third-party service like report-uri.com).
4. **Enforce:** Change `headerName` in `src/lib/api/security-headers.ts` from `"Content-Security-Policy-Report-Only"` to `"Content-Security-Policy"`. The same change in `next.config.ts` for the static fallback CSP.
5. **Verify:** Test all application flows after enforcement — login, manuscript upload, analysis, billing checkout (which redirects to Stripe-hosted checkout page).

### Known considerations for enforcement

- **Stripe Checkout:** When the user is redirected to `checkout.stripe.com`, that page is a full navigation (not an iframe), so CSP does not restrict it. The redirect back to Verse is covered by the existing CSP. No changes needed.
- **Supabase Auth:** OAuth flows redirect to external providers (e.g. Google), which is also full navigation. CSP does not restrict navigation targets by default. No changes needed.
- **Future third-party scripts:** If analytics, error tracking, or other third-party scripts are added, their domains must be added to `script-src` and `connect-src`. Use the nonce pattern — pass the nonce to `<Script nonce={nonce}>` — rather than allowlisting domains where possible.

---

## Hosting Platform Considerations

Hosting platforms (Vercel, Netlify, Cloudflare Pages) may add their own security headers. These headers from `next.config.ts` and `proxy.ts` are application-level and may be overridden or supplemented by the platform.

Before deployment, verify:
1. The platform is not stripping or duplicating these headers.
2. If the platform adds its own HSTS, the values are compatible.
3. If the platform adds its own CSP, it doesn't conflict with ours.

---

## Remaining Limitations

1. **CSP is report-only** — not yet enforced. See rollout plan above.
2. **No `report-uri` / `report-to`** — violations are only visible in browser DevTools, not collected server-side. Consider adding a reporting endpoint in production.
3. **HSTS `preload` not set** — requires manual submission to the preload list after confirming the production domain is HTTPS-only.
4. **Static fallback CSP uses `'unsafe-inline'`** — routes outside the proxy matcher (if any remain) get a weaker CSP. The proxy matcher now covers all page routes, so this is a safety net only.
