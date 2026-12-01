import { buildTrustedOrigins } from "@/lib/trusted-origins";

// CSRF check for cookie-authenticated POST route handlers. Server actions get
// Next's own origin check; a route handler has to ask for it: the browser's
// Origin must be this app (the request's own origin or a configured app URL),
// and Sec-Fetch-Site, when sent, must say same-origin. No Origin, no entry.
export function sameOrigin(req: Request, env: Record<string, string | undefined> = process.env): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const allowed = new Set([new URL(req.url).origin, ...buildTrustedOrigins(env)]);
  return allowed.has(origin);
}
