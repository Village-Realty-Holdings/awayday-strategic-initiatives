import { describe, expect, it } from "vitest";
import { sameOrigin } from "./same-origin";

const req = (headers: Record<string, string>, url = "https://si.example.com/api/review-sources") => new Request(url, { method: "POST", headers });
const env = { APP_URL: "https://si.example.com" };

describe("sameOrigin (CSRF check for cookie-authenticated POST routes)", () => {
  it("accepts the app's own origin", () => {
    expect(sameOrigin(req({ origin: "https://si.example.com", "sec-fetch-site": "same-origin" }), env)).toBe(true);
    expect(sameOrigin(req({ origin: "http://localhost:3000" }, "http://localhost:3000/api/review-sources"), {})).toBe(true);
  });

  it("refuses a missing Origin, another site, and cross-site fetch metadata", () => {
    expect(sameOrigin(req({}), env)).toBe(false);
    expect(sameOrigin(req({ origin: "https://evil.example" }), env)).toBe(false);
    expect(sameOrigin(req({ origin: "null" }), env)).toBe(false);
    expect(sameOrigin(req({ origin: "https://si.example.com", "sec-fetch-site": "cross-site" }), env)).toBe(false);
    expect(sameOrigin(req({ origin: "https://si.example.com.evil.example" }), env)).toBe(false);
  });
});
