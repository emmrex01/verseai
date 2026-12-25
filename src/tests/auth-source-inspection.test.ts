/**
 * SOURCE-CODE INSPECTION: these read files as text. They check that a line is
 * present; they do NOT prove the code behaves correctly.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(import.meta.dirname, "..", p), "utf-8");

describe("source inspection (not behavioural proof)", () => {
  it("free-check has no user auth and references rate limiting", () => {
    const src = read("app/api/free-check/route.ts");
    expect(src).not.toContain("auth.getUser");
    expect(src).toContain("checkRateLimit");
  });

  it("manuscript success path filters the book update by owner_id", () => {
    expect(read("app/api/books/[bookId]/manuscript/route.ts")).toMatch(/\.eq\("id",\s*bookId\)[\s\S]*\.eq\("owner_id"/);
  });

  it("admin email list is not a NEXT_PUBLIC_ variable", () => {
    const src = read("lib/env.ts");
    expect(src).toContain("process.env.ADMIN_EMAILS");
    expect(src).not.toContain("NEXT_PUBLIC_ADMIN_EMAILS");
  });

  it("service-role client disables session persistence", () => {
    const src = read("lib/supabase/admin.ts");
    expect(src).toContain("persistSession: false");
    expect(src).toContain("autoRefreshToken: false");
  });

  it("proxy contains the signed-out /app to /login redirect", () => {
    const src = read("proxy.ts");
    expect(src).toMatch(/pathname\.startsWith\("\/app"\)/);
    expect(src).toContain('"/login"');
  });

  it("signout calls signOut and uses a 303", () => {
    const src = read("app/auth/signout/route.ts");
    expect(src).toContain("signOut()");
    expect(src).toContain("303");
  });

  it("login form uses the shared redirect helper", () => {
    expect(read("components/auth-form.tsx")).toContain('safeRedirectPath(params.get("next")');
  });
});
