import { rateLimit } from "@/lib/rate-limit";

// The AI features' shared rate limit: 40 Claude calls an hour per user, counted
// per model call (an assistant turn of several rounds counts each round). The
// limiter itself is rate-limit.ts; this only names the shared key and window.

export const AI_CALLS_PER_HOUR = 40;

/** Charges one Claude call to the user. Null when allowed, else the refusal to show. */
export async function chargeAiCall(userId: string): Promise<string | null> {
  const limit = await rateLimit(`ai:${userId}`, AI_CALLS_PER_HOUR, 60 * 60 * 1000);
  return limit.allowed ? null : `Too many AI requests. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.`;
}
