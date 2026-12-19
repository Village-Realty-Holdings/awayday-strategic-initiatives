import { describe, it, expect } from "vitest";
import { exemptFromAppTotp, sessionSignedInWithEntra } from "../src/lib/mfa-policy";
import { signInMethodFromPath } from "../src/lib/mcp-oauth";

// The reported bug: an Entra sign-in by someone who ALSO holds a password was
// sent to /setup-mfa, because the gate only looked at the account's rows.
describe("an Entra session skips app TOTP, decided by how THIS session signed in", () => {
  const methodFor = (path: string, params?: Record<string, unknown>) => ({ signInMethod: signInMethodFromPath(path, params) });

  it("Microsoft callback session is exempt, whatever else the account holds", () => {
    expect(sessionSignedInWithEntra(methodFor("/callback/:id", { id: "microsoft" }))).toBe(true);
  });

  it("password and two-factor sign-ins of the same account are not", () => {
    expect(sessionSignedInWithEntra(methodFor("/sign-in/email"))).toBe(false);
    expect(sessionSignedInWithEntra(methodFor("/two-factor/verify-totp"))).toBe(false);
    expect(sessionSignedInWithEntra(methodFor("/magic-link/verify"))).toBe(false);
  });

  it("a session with no recorded method (older sessions) is not", () => {
    expect(sessionSignedInWithEntra({})).toBe(false);
    expect(sessionSignedInWithEntra({ signInMethod: null })).toBe(false);
    expect(sessionSignedInWithEntra(null)).toBe(false);
  });
});

describe("app TOTP enrolment: only password holders must enrol", () => {
  it("password (credential) account must enrol", () => {
    expect(exemptFromAppTotp([{ providerId: "credential", password: "hash" }])).toBe(false);
  });

  it("Microsoft-only account is exempt (Entra handles MFA)", () => {
    expect(exemptFromAppTotp([{ providerId: "microsoft", password: null }])).toBe(true);
  });

  it("sign-in-link user with no account rows is exempt", () => {
    expect(exemptFromAppTotp([])).toBe(true);
  });

  it("Microsoft-linked user who ALSO holds a password must still enrol", () => {
    expect(
      exemptFromAppTotp([
        { providerId: "microsoft", password: null },
        { providerId: "credential", password: "hash" },
      ]),
    ).toBe(false);
  });
});

// The same rule drives the /setup-mfa page, which stays reachable by URL even
// though requireSession no longer routes passwordless accounts to it. Before
// 18 September it showed a password box unconditionally, so an account with no
// password could sign in, land here and never get out. Mohan Chandolu hit it
// live on the tuck-in call.
describe("the /setup-mfa password step follows the same rule", () => {
  const needsPassword = (accounts: { providerId: string; password: string | null }[]) =>
    !exemptFromAppTotp(accounts);

  it("shows no password box to an account that has no password", () => {
    expect(needsPassword([{ providerId: "microsoft", password: null }])).toBe(false);
    expect(needsPassword([])).toBe(false);
  });

  it("still asks a password holder to confirm it", () => {
    expect(needsPassword([{ providerId: "credential", password: "hash" }])).toBe(true);
  });
});
