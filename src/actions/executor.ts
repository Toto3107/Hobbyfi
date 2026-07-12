import { withVendorScope } from "../db/pg";
import { logAudit } from "../audit/log";

/**
 * The ONLY function in the codebase that mutates memberships/bookings.
 * Called exclusively by the workflow's resume step, after a human
 * approval event -- never directly by the LLM. Still runs inside
 * withVendorScope so RLS applies here too, not just on reads.
 */
export async function decideAction(vendorId: string, pendingActionId: string, decision: "approved" | "rejected", decidedBy = "vendor") {
  return withVendorScope(vendorId, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM pending_actions WHERE id = $1 AND vendor_id = $2`,
      [pendingActionId, vendorId]
    );
    const action = rows[0];
    if (!action) throw new Error("Pending action not found");
    if (action.status !== "pending") {
      return { status: action.status, idempotent: true };
    }

    if (decision === "rejected") {
      await client.query(`UPDATE pending_actions SET status = 'rejected', decided_at = now() WHERE id = $1`, [pendingActionId]);
      await logAudit({ vendorId, actor: "vendor", eventType: "action_rejected", detail: { pendingActionId, decidedBy } });
      return { status: "rejected" };
    }

    await client.query(`UPDATE pending_actions SET status = 'approved', decided_at = now() WHERE id = $1`, [pendingActionId]);
    await logAudit({ vendorId, actor: "vendor", eventType: "action_approved", detail: { pendingActionId, decidedBy } });

    const diff = action.diff_json; // jsonb column, already parsed by pg driver
    if (action.target_table === "memberships" && diff.field === "end_date") {
      await client.query(`UPDATE memberships SET end_date = $1 WHERE id = $2 AND vendor_id = $3`, [diff.new, action.target_id, vendorId]);
    } else {
      throw new Error(`Executor does not know how to apply diff for table=${action.target_table} field=${diff.field}`);
    }

    await client.query(`UPDATE pending_actions SET status = 'executed' WHERE id = $1`, [pendingActionId]);
    await logAudit({ vendorId, actor: "executor", eventType: "action_executed", detail: { pendingActionId, appliedDiff: diff } });

    return { status: "executed", diff };
  });
}
