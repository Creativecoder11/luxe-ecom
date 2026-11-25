/**
 * Which sign-in page an account may use, and what to tell someone on the wrong one.
 *
 * Customers sign in at /login, staff at /admin/login (separate session audiences). A precise
 * message ("this is a staff account, use staff sign-in") is shown **only after the password was
 * verified**, so it tells nobody anything they could not already learn by signing in; unknown
 * emails, wrong passwords and disabled accounts all get the same generic message (no account
 * enumeration).
 */

export type SignInPage = "customer" | "staff";

export interface SignInFacts {
  page: SignInPage;
  /** null when no user has this email. */
  kind: "STAFF" | "CUSTOMER" | null;
  userActive: boolean;
  /** Staff only: an ACTIVE staff_members row (with a role) exists. */
  hasActiveStaffRecord: boolean;
  passwordCorrect: boolean;
}

export type SignInDecision =
  | { outcome: "proceed" }
  | { outcome: "invalid" }
  | { outcome: "wrong_page"; use: SignInPage }
  | { outcome: "staff_access_missing" };

export function decideSignIn(f: SignInFacts): SignInDecision {
  if (f.kind === null || !f.userActive || !f.passwordCorrect) return { outcome: "invalid" };
  if (f.page === "customer") return f.kind === "CUSTOMER" ? { outcome: "proceed" } : { outcome: "wrong_page", use: "staff" };
  if (f.kind === "CUSTOMER") return { outcome: "wrong_page", use: "customer" };
  return f.hasActiveStaffRecord ? { outcome: "proceed" } : { outcome: "staff_access_missing" };
}

export const SIGN_IN_MESSAGES = {
  invalid: "Incorrect email or password.",
  useStaff: "This is a staff account. Please use Staff sign-in at /admin/login.",
  useCustomer: "This is a customer account. Please sign in on the store's sign-in page (/login).",
  staffAccessMissing: "Staff access is not set up for this account yet (no active staff role). Ask a business owner to add you under Staff & roles.",
} as const;

export function signInMessage(d: Exclude<SignInDecision, { outcome: "proceed" }>): string {
  if (d.outcome === "wrong_page") return d.use === "staff" ? SIGN_IN_MESSAGES.useStaff : SIGN_IN_MESSAGES.useCustomer;
  if (d.outcome === "staff_access_missing") return SIGN_IN_MESSAGES.staffAccessMissing;
  return SIGN_IN_MESSAGES.invalid;
}
