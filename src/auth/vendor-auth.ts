import jwt from "jsonwebtoken";
import { Request, Response, NextFunction } from "express";
import { getOwnerPool } from "../db/pg";

/**
 * Demo-scale auth: a signed JWT with { vendorId } as its only claim.
 * In production this would be issued by a real login flow (vendor logs
 * into the portal, portal backend issues this token) -- not something
 * a client can construct itself.
 *
 * The critical property this fixes: BEFORE this file existed, every
 * route read `vendorId` straight from req.body, meaning any caller could
 * type `{"vendorId": "v2"}` and read/write vendor v2's data regardless of
 * who they actually are. Row-level scoping in the SQL layer (vendor_id = ?)
 * only isolates vendors from each other if the vendorId itself is trustworthy.
 * It wasn't. This is that fix.
 */

const JWT_SECRET = process.env.JWT_SECRET || "dev-only-secret-do-not-use-in-prod";

export interface AuthedRequest extends Request {
  vendorId?: string;
}

export function issueVendorToken(vendorId: string): string {
  return jwt.sign({ vendorId }, JWT_SECRET, { expiresIn: "12h" });
}

export async function requireVendorAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization; // expects "Bearer <token>"
  if (!header?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing or malformed Authorization header" });
  }

  try {
    const payload = jwt.verify(header.slice(7), JWT_SECRET) as { vendorId: string };
    const { rows } = await getOwnerPool().query("SELECT id FROM vendors WHERE id = $1", [payload.vendorId]);
    if (!rows[0]) return res.status(401).json({ error: "Token refers to an unknown vendor" });

    req.vendorId = payload.vendorId; // the ONLY trusted source of vendorId from here on
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

/**
 * Guardrail against a caller trying to smuggle a different vendorId through
 * the request body/params after auth has already established the real one
 * (e.g. someone reusing an old client that still sends vendorId in the body).
 * We don't silently trust the body value even if it happens to match --
 * we always overwrite it with the authenticated value.
 */
export function pinVendorIdFromAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  if (req.body && typeof req.body === "object") req.body.vendorId = req.vendorId;
  next();
}
