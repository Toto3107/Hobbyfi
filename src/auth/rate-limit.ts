import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { AuthedRequest } from "./vendor-auth";

/**
 * Scoped by vendorId (post-auth), not by IP -- IP-based limiting is the
 * default but is wrong for a B2B portal where multiple vendors can share
 * an office network/NAT, and a single vendor could rotate IPs.
 *
 * Chat endpoint is the expensive one (each call can trigger several Claude
 * tool-calling turns), so it gets a tighter limit than plain read/dashboard
 * endpoints.
 */
export const chatRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15, // 15 chat messages/minute/vendor -- generous for a human, blocks a script
  keyGenerator: (req: AuthedRequest) => req.vendorId || ipKeyGenerator(req.ip || "unknown"),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many messages -- please slow down and try again in a minute." },
});

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120, // dashboard polling (pending actions, audit log) is cheap, allow more
  keyGenerator: (req: AuthedRequest) => req.vendorId || ipKeyGenerator(req.ip || "unknown"),
  standardHeaders: true,
  legacyHeaders: false,
});
