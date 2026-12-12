/**
 * Client-side API fetch wrapper that includes CSRF protection headers.
 *
 * All state-changing requests (POST, PUT, PATCH, DELETE) to cookie-authenticated
 * API routes must include the `X-Requested-With` header. This prevents form-based
 * CSRF attacks because HTML forms cannot set custom headers.
 *
 * Usage:
 *   import { apiFetch } from "@/lib/api/client";
 *   const res = await apiFetch("/api/books/123/analyze", { method: "POST" });
 */

const CSRF_HEADER = "X-Requested-With";
const CSRF_VALUE = "XMLHttpRequest";

/**
 * Wrapper around `fetch` that automatically adds the CSRF custom header
 * to state-changing requests. Same signature as `fetch`.
 */
export async function apiFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const needsCsrf = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

  if (needsCsrf) {
    const headers = new Headers(init?.headers);
    if (!headers.has(CSRF_HEADER)) {
      headers.set(CSRF_HEADER, CSRF_VALUE);
    }
    return fetch(input, { ...init, headers });
  }

  return fetch(input, init);
}
