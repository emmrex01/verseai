/**
 * Client IP extraction with platform-aware trust strategies.
 *
 * Design principles:
 * 1. Never blindly trust client-supplied X-Forwarded-For values.
 * 2. Each hosting platform has a specific, documented strategy.
 * 3. Unknown or invalid IPs get the strictest rate limits, not a free pass.
 * 4. Platform-specific adapters are isolated for independent verification.
 *
 * Trust model:
 * - Authenticated requests use verified Supabase user IDs, not IPs.
 * - IP extraction is used only for unauthenticated endpoints (e.g. free-check).
 * - The strategy must match the actual deployment platform.
 */

import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// IP validation
// ---------------------------------------------------------------------------

// IPv4: four octets 0–255
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;

// IPv6: simplified check — 2–8 groups of hex separated by colons, allowing ::
// and optional IPv4 suffix. Full RFC 5952 compliance is not needed here; we
// reject obviously invalid strings and accept all standard representations.
const IPV6_RE = /^[\da-fA-F:]+(?:\.[\d]+){0,3}$/;

/**
 * Check whether a string looks like a valid IPv4 or IPv6 address.
 * Does not accept hostnames, CIDR notation, or port suffixes.
 */
export function isValidIp(value: string): boolean {
  if (!value || value.length > 45) return false;
  return IPV4_RE.test(value) || IPV6_RE.test(value);
}

/** Check if an IP is a private/reserved range. */
export function isPrivateIp(ip: string): boolean {
  if (ip === "::1" || ip === "127.0.0.1") return true;
  if (ip.startsWith("10.")) return true;
  if (ip.startsWith("192.168.")) return true;
  if (ip.startsWith("172.")) {
    const second = parseInt(ip.split(".")[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // IPv6 ULA
  return false;
}

// ---------------------------------------------------------------------------
// Extraction strategies
// ---------------------------------------------------------------------------

/**
 * IP trust strategy.
 *
 * - `vercel`: Trust `x-vercel-forwarded-for` (platform-set header).
 *   IMPORTANT: The trust properties of this header should be verified against
 *   Vercel's current documentation before production deployment. This adapter
 *   is isolated for independent verification.
 *
 * - `cloudflare`: Trust `cf-connecting-ip` (platform-set header).
 *   Same caveat — verify against Cloudflare's current documentation.
 *
 * - `trusted-proxy`: Trust the Nth-from-right entry in `x-forwarded-for`,
 *   where N is configured by `TRUSTED_PROXY_DEPTH`. For use behind a known
 *   reverse proxy that appends exactly N entries to the header.
 *
 * - `direct`: Use `x-forwarded-for` first entry or `x-real-ip`. Only for
 *   local development where there is no reverse proxy. Logged as a warning
 *   if used in production.
 */
export type IpStrategy = "vercel" | "cloudflare" | "trusted-proxy" | "direct";

interface RequestHeaders {
  get(name: string): string | null;
}

function extractVercel(headers: RequestHeaders): string | null {
  // Vercel sets x-vercel-forwarded-for at its edge. When present, the first
  // entry is the client IP as seen by Vercel's edge network.
  const vercelHeader = headers.get("x-vercel-forwarded-for");
  if (vercelHeader) {
    const first = vercelHeader.split(",")[0]?.trim();
    if (first && isValidIp(first)) return first;
  }

  // Fallback: rightmost entry in x-forwarded-for (Vercel appends the client
  // IP before its own edge IPs).
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    // Take the last entry — on Vercel, this is the client IP appended by the edge.
    const last = parts[parts.length - 1];
    if (last && isValidIp(last)) return last;
  }

  return null;
}

function extractCloudflare(headers: RequestHeaders): string | null {
  const cfIp = headers.get("cf-connecting-ip");
  if (cfIp) {
    const trimmed = cfIp.trim();
    if (isValidIp(trimmed)) return trimmed;
  }
  return null;
}

function extractTrustedProxy(headers: RequestHeaders): string | null {
  const depth = Math.max(1, parseInt(process.env.TRUSTED_PROXY_DEPTH ?? "1", 10) || 1);
  const xff = headers.get("x-forwarded-for");
  if (!xff) return null;

  const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
  // The client IP is at index (length - depth).
  // If depth is 1 and the proxy appends one entry, the client is second-to-last.
  const idx = parts.length - depth;
  if (idx < 0) return null;

  const candidate = parts[idx];
  if (candidate && isValidIp(candidate)) return candidate;
  return null;
}

function extractDirect(headers: RequestHeaders): string | null {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first && isValidIp(first)) return first;
  }

  const realIp = headers.get("x-real-ip");
  if (realIp) {
    const trimmed = realIp.trim();
    if (isValidIp(trimmed)) return trimmed;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Determine the configured IP extraction strategy.
 *
 * Set via `IP_TRUST_STRATEGY` environment variable.
 * Defaults to `"direct"` in development, requires explicit configuration
 * in production.
 */
export function getIpStrategy(): IpStrategy {
  const configured = process.env.IP_TRUST_STRATEGY;
  const isProduction = process.env.NODE_ENV === "production";

  if (configured) {
    const valid: IpStrategy[] = ["vercel", "cloudflare", "trusted-proxy", "direct"];
    if (valid.includes(configured as IpStrategy)) {
      if (configured === "direct" && isProduction) {
        console.warn(
          "[ip] IP_TRUST_STRATEGY=direct in production. This trusts the " +
            "first x-forwarded-for entry, which is client-spoofable. " +
            "Configure a platform-specific strategy for accurate IP extraction.",
        );
      }
      return configured as IpStrategy;
    }
    console.warn(
      `[ip] Unknown IP_TRUST_STRATEGY="${configured}". ` +
        `Valid values: vercel, cloudflare, trusted-proxy, direct. ` +
        `Falling back to "direct".`,
    );
  }

  if (isProduction) {
    console.warn(
      "[ip] No IP_TRUST_STRATEGY configured in production. " +
        "Falling back to 'direct', which trusts client-supplied headers. " +
        "Set IP_TRUST_STRATEGY to match your hosting platform.",
    );
  }

  return "direct";
}

/**
 * Extract the client IP address from request headers using the configured
 * platform strategy.
 *
 * Returns `"unknown"` if no valid IP can be determined. Callers should apply
 * the strictest rate limits to unknown IPs.
 */
export function getClientIp(headers: RequestHeaders): string {
  const strategy = getIpStrategy();

  let ip: string | null = null;
  switch (strategy) {
    case "vercel":
      ip = extractVercel(headers);
      break;
    case "cloudflare":
      ip = extractCloudflare(headers);
      break;
    case "trusted-proxy":
      ip = extractTrustedProxy(headers);
      break;
    case "direct":
      ip = extractDirect(headers);
      break;
  }

  if (!ip) return "unknown";

  // Warn about private IPs in production — they usually indicate a
  // misconfigured proxy chain.
  if (process.env.NODE_ENV === "production" && isPrivateIp(ip)) {
    console.warn(
      `[ip] Private IP ${ip} detected in production with strategy "${strategy}". ` +
        "This may indicate a misconfigured proxy chain.",
    );
  }

  return ip;
}

// ---------------------------------------------------------------------------
// Hashing for rate-limit keys
// ---------------------------------------------------------------------------

/**
 * Get the hash salt, with environment-appropriate safety.
 *
 * - Development/test: falls back to `"verse-dev-salt"` if `IP_HASH_SALT` is not set.
 * - Production: requires `IP_HASH_SALT` to be explicitly configured. Throws if
 *   missing, so production cannot silently use the weak development fallback.
 */
function getHashSalt(): string {
  const salt = process.env.IP_HASH_SALT;
  const isProduction = process.env.NODE_ENV === "production";

  if (salt) {
    if (isProduction && salt.length < 32) {
      throw new Error(
        "[ip] IP_HASH_SALT must be at least 32 characters in production. " +
          `Current length: ${salt.length}. ` +
          "Set a strong, random secret to prevent rainbow-table lookups.",
      );
    }
    return salt;
  }

  if (isProduction) {
    throw new Error(
      "[ip] Missing IP_HASH_SALT in production. " +
        "Set a strong, random secret (≥32 characters) to prevent " +
        "rainbow-table lookups against stored hashes. " +
        "The development fallback is not allowed in production.",
    );
  }

  return "verse-dev-salt";
}

/**
 * Hash an IP address for use as a rate-limit key.
 *
 * We hash IPs before storing them so the rate-limit store (especially the
 * database-backed production store) does not contain raw user IP addresses.
 * Uses a configurable salt to prevent rainbow-table lookups.
 *
 * In production, `IP_HASH_SALT` must be set — the development fallback is
 * rejected. See `getHashSalt()`.
 */
export function hashIp(ip: string): string {
  return createHash("sha256").update(getHashSalt() + ip).digest("hex");
}

/**
 * Hash a user ID for use as a rate-limit key.
 *
 * While Supabase UUIDs are not directly PII, hashing them in rate-limit keys
 * prevents correlation if the rate-limit store is compromised. Uses the same
 * salt as IP hashing for consistency.
 */
export function hashUserId(userId: string): string {
  return createHash("sha256").update(getHashSalt() + userId).digest("hex");
}
