import { randomUUID } from "crypto";
import { withVendorScope } from "../db/pg";
import { logAudit } from "../audit/log";

export const ALLOWED_ACTIONS = {
  extend_trial: { targetTable: "memberships" },
  update_membership_date: { targetTable: "memberships" },
} as const;

export type ActionType = keyof typeof ALLOWED_ACTIONS;

export async function proposeAction(input: {
  vendorId: string;
  actionType: ActionType;
  membershipId: string;
  newEndDate: string;
  oldEndDate: string;
  reason: string;
  idempotencyKey?: string; // caller-supplied dedupe key (e.g. hash of tool call args)
}) {
  if (!ALLOWED_ACTIONS[input.actionType]) {
    throw new Error(`Action type "${input.actionType}" is not on the allowlist.`);
  }

  const id = randomUUID();
  const idempotencyKey = input.idempotencyKey ?? randomUUID();

  const row = await withVendorScope(input.vendorId, async (client) => {
    // ON CONFLICT on idempotency_key: if the agent (or a retried request)
    // stages the exact same proposed change twice, the second call returns
    // the existing row instead of creating a duplicate pending action.
    const { rows } = await client.query(
      `INSERT INTO pending_actions
        (id, vendor_id, action_type, target_table, target_id, diff_json, reason, requested_by, status, idempotency_key, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'agent','pending',$8, now())
       ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
       RETURNING id, (xmax = 0) AS inserted`,
      [
        id, input.vendorId, input.actionType, ALLOWED_ACTIONS[input.actionType].targetTable,
        input.membershipId, JSON.stringify({ field: "end_date", old: input.oldEndDate, new: input.newEndDate }),
        input.reason, idempotencyKey,
      ]
    );
    return rows[0];
  });

  if (row.inserted) {
    await logAudit({
      vendorId: input.vendorId, actor: "agent", eventType: "action_proposed",
      detail: { pendingActionId: row.id, ...input },
    });
  }

  return {
    pendingActionId: row.id,
    status: "pending",
    message: row.inserted
      ? "Action staged for vendor approval. Nothing has changed yet -- waiting in the Pending Actions dashboard."
      : "This exact change was already staged -- reusing the existing pending action.",
  };
}

export async function listPendingActions(vendorId: string) {
  return withVendorScope(vendorId, async (client) => {
    const { rows } = await client.query(
      `SELECT id, vendor_id, action_type, target_table, target_id, diff_json,
              reason, requested_by, status, created_at, decided_at
       FROM pending_actions WHERE vendor_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [vendorId]
    );
    return rows;
  });
}
