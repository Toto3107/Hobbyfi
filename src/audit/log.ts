import { randomUUID } from "crypto";
import { withVendorScope } from "../db/pg";

export async function logAudit(entry: {
  vendorId: string;
  actor: "agent" | "vendor" | "executor";
  eventType: "read_query" | "action_proposed" | "action_approved" | "action_rejected" | "action_executed";
  detail: Record<string, unknown>;
}) {
  await withVendorScope(entry.vendorId, (client) =>
    client.query(
      `INSERT INTO audit_log (id, vendor_id, actor, event_type, detail_json, created_at)
       VALUES ($1, $2, $3, $4, $5, now())`,
      [randomUUID(), entry.vendorId, entry.actor, entry.eventType, JSON.stringify(entry.detail)]
    )
  );
}

export async function getAuditLog(vendorId: string, limit = 100) {
  return withVendorScope(vendorId, async (client) => {
    const { rows } = await client.query(
      `SELECT id, vendor_id, actor, event_type, detail_json, created_at
       FROM audit_log WHERE vendor_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [vendorId, limit]
    );
    return rows;
  });
}
