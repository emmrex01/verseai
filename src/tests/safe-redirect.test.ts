/** UNIT TESTS: the pure helper used by the auth callback and the login form. */
import { describe, it, expect } from "vitest";
import { safeRedirectPath } from "@/lib/safe-redirect";

describe("safeRedirectPath", () => {
  it.each(["/app", "/app/books/abc", "/app/billing?plan=pro", "/app#top"])("keeps %s", (v) => {
    expect(safeRedirectPath(v)).toBe(v);
  });

  it.each([null, undefined, "", "app", "https://evil.com", "//evil.com", "/\\evil.com", "/\t/evil.com", "/\r\n/evil.com", "javascript:alert(1)", "/%", "/%zz", "/app%2"])(
    "replaces %j with the fallback",
    (v) => {
      expect(safeRedirectPath(v)).toBe("/app");
    },
  );

  it("uses the fallback it is given", () => {
    expect(safeRedirectPath("//evil.com", "/app/billing")).toBe("/app/billing");
  });

  it("never accepts a value that resolves to another site", () => {
    const parts = ["/", "\\", "\t", "\n", "\u0000", " ", ".", "..", "%2F", "%5C", "@", ":", "?", "#", "evil.com", "／"];
    let accepted = 0;
    for (const a of parts) for (const b of parts) for (const c of parts) {
      const out = safeRedirectPath(`/${a}${b}${c}`);
      expect(new URL(out, "https://verse.test").origin).toBe("https://verse.test");
      if (out !== "/app") accepted++;
    }
    expect(accepted).toBeGreaterThan(0);
  });
});
