const BASE = "https://verse.invalid";

/** Returns `value` only if it is a same-site path, otherwise `fallback`. */
export function safeRedirectPath(value: string | null | undefined, fallback = "/app"): string {
  if (!value || !value.startsWith("/")) return fallback;
  // URL parsing treats "\" as "/" and drops tabs and newlines, so "/\host" leaves the site.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  // A "%" that does not start a two-digit hex escape makes the path malformed.
  if (/%(?![0-9a-fA-F]{2})/.test(value)) return fallback;
  try {
    return new URL(value, BASE).origin === BASE ? value : fallback;
  } catch {
    return fallback;
  }
}
