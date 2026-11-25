import { describe, expect, it } from "vitest";
import { decideSignIn, SIGN_IN_MESSAGES, signInMessage, type SignInFacts } from "@/modules/identity/sign-in-policy";
import { verifyPassword } from "@/lib/auth/password";

const base: SignInFacts = { page: "customer", kind: "CUSTOMER", userActive: true, hasActiveStaffRecord: false, passwordCorrect: true };

describe("sign-in policy", () => {
  it("lets each account type in on its own page", () => {
    expect(decideSignIn(base)).toEqual({ outcome: "proceed" });
    expect(decideSignIn({ ...base, page: "staff", kind: "STAFF", hasActiveStaffRecord: true })).toEqual({ outcome: "proceed" });
  });

  it("points a staff account on the customer page to staff sign-in (the reported bug)", () => {
    const d = decideSignIn({ ...base, kind: "STAFF", hasActiveStaffRecord: true });
    expect(d).toEqual({ outcome: "wrong_page", use: "staff" });
    expect(signInMessage(d as Exclude<typeof d, { outcome: "proceed" }>)).toMatch(/\/admin\/login/);
  });

  it("points a customer account on the staff page to the store sign-in", () => {
    expect(decideSignIn({ ...base, page: "staff" })).toEqual({ outcome: "wrong_page", use: "customer" });
  });

  it("explains a STAFF account without an active staff role (kind changed by hand)", () => {
    const d = decideSignIn({ ...base, page: "staff", kind: "STAFF", hasActiveStaffRecord: false });
    expect(d).toEqual({ outcome: "staff_access_missing" });
    expect(signInMessage(d as { outcome: "staff_access_missing" })).toBe(SIGN_IN_MESSAGES.staffAccessMissing);
  });

  it.each<[string, Partial<SignInFacts>]>([
    ["unknown email", { kind: null }],
    ["wrong password on the wrong page", { kind: "STAFF", passwordCorrect: false }],
    ["wrong password, staff without role", { page: "staff", kind: "STAFF", passwordCorrect: false }],
    ["disabled account with the right password", { kind: "STAFF", userActive: false }],
  ])("stays generic for %s (no account enumeration)", (_, facts) => {
    const d = decideSignIn({ ...base, ...facts });
    expect(d).toEqual({ outcome: "invalid" });
    expect(signInMessage(d as { outcome: "invalid" })).toBe("Incorrect email or password.");
  });

  it("the dummy hash used for unknown emails never verifies", async () => {
    expect(await verifyPassword({ hash: `${"0".repeat(32)}:${"0".repeat(128)}`, password: "anything-at-all" })).toBe(false);
  });
});
