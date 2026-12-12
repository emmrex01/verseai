/**
 * Shared trusted origin resolution for CORS and CSRF.
 *
 * In production (NODE_ENV === "production"), a valid trusted origin MUST be
 * configured via NEXT_PUBLIC_SITE_URL or VERCEL_PROJECT_PRODUCTION_URL.
 * The localhost fallback is only available in development.
 *
 * This module is intentionally simple and has no dependencies beyond
 * environment variables so it can be imported from the proxy, CORS, and
 * CSRF modules without circular dependency issues.
 */

const ALLOWED_PROTOCOLS = ["http:", "https:"];

/**
 * Validate that a string looks like a valid origin (scheme + host, no path).
 * Returns the normalised origin or null if invalid.
 */
function parseOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (!ALLOWED_PROTOCOLS.includes(url.protocol)) return null;
    // Origin = scheme + host (host includes port if non-default)
    const origin = `${url.protocol}//${url.host}`;
    // Reject if the input had a meaningful path beyond "/"
    if (url.pathname !== "/" && url.pathname !== "") return null;
    return origin;
  } catch {
    return null;
  }
}

/**
 * Resolve the application's trusted origin.
 *
 * Priority:
 *   1. NEXT_PUBLIC_SITE_URL (explicit, recommended for production)
 *   2. VERCEL_PROJECT_PRODUCTION_URL (auto-set by Vercel)
 *   3. http://localhost:3000 (development only)
 *
 * In production (NODE_ENV === "production"), throws if no valid origin is
 * configured — this surfaces misconfiguration immediately rather than
 * silently falling back to localhost.
 */
export function getAllowedOrigin(): string {
  const isProduction = process.env.NODE_ENV === "production";

  // 1. Explicit site URL
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (siteUrl) {
    const stripped = siteUrl.replace(/\/$/, "");
    const parsed = parseOrigin(stripped);
    if (!parsed) {
      throw new Error(
        `NEXT_PUBLIC_SITE_URL is not a valid origin: "${siteUrl}". ` +
        `Expected a URL with http: or https: protocol and no path, ` +
        `e.g. "https://verse.example.com".`,
      );
    }
    return parsed;
  }

  // 2. Vercel auto-set URL
  const vercelUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (vercelUrl) {
    // Vercel provides just the hostname, without protocol
    const parsed = parseOrigin(`https://${vercelUrl}`);
    if (!parsed) {
      throw new Error(
        `VERCEL_PROJECT_PRODUCTION_URL is not a valid hostname: "${vercelUrl}".`,
      );
    }
    return parsed;
  }

  // 3. Development fallback
  if (isProduction) {
    throw new Error(
      "Missing trusted origin configuration in production. " +
      "Set NEXT_PUBLIC_SITE_URL to your application's public URL " +
      '(e.g. "https://verse.example.com"). ' +
      "The localhost fallback is only available in development.",
    );
  }

  return "http://localhost:3000";
}
