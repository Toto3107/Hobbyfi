import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { createHash } from "crypto";
import { runMetric } from "../query/engine";
import { withVendorScope } from "../db/pg";

/**
 * BUG FIX: Mastra's tool executor calls execute(inputData, context) as TWO
 * positional arguments -- inputData is the validated tool-call input (the
 * fields from inputSchema), context is a separate object carrying
 * requestContext, agent/workflow info, etc. Every tool below was previously
 * written as execute: async ({ context, requestContext }) => {...}, a
 * single-object destructure that actually destructured INPUT DATA (so
 * `context` and `requestContext` were always undefined -- requestContext
 * silently fell back to a fresh empty RequestContext inside Mastra's
 * wrapper, which is exactly why every tool call failed with
 * "no authenticated vendorId in request context").
 */
function requireVendorId(requestContext: any): string {
  const vendorId = requestContext?.get?.("vendorId");
  if (!vendorId) throw new Error("Internal error: no authenticated vendorId in request context");
  return vendorId;
}

function idempotencyKeyFor(vendorId: string, actionType: string, membershipId: string, newEndDate: string) {
  return createHash("sha256").update(`${vendorId}:${actionType}:${membershipId}:${newEndDate}`).digest("hex");
}

async function startApprovalWorkflow(input: {
  vendorId: string;
  actionType: "extend_trial" | "update_membership_date";
  membershipId: string;
  oldEndDate: string;
  newEndDate: string;
  reason: string;
}): Promise<{ pendingActionId?: string; status: string; message: string }> {
  const { mastra } = await import("./index");
  const workflow = mastra.getWorkflow("approvalWorkflow" as any);
  const run = await workflow.createRun();
  const idempotencyKey = idempotencyKeyFor(input.vendorId, input.actionType, input.membershipId, input.newEndDate);
  const result = await run.start({ inputData: { ...input, idempotencyKey } });

  if (result.status === "suspended") {
    const stepPayload = (result as any).suspendPayload?.["request-approval"];
    const pendingActionId = stepPayload?.pendingActionId;
    await withVendorScope(input.vendorId, (client) =>
      client.query(`UPDATE pending_actions SET workflow_run_id = $1 WHERE id = $2`, [run.runId, pendingActionId])
    );
    return {
      pendingActionId,
      status: "pending",
      message: "Action staged for vendor approval. Nothing has changed yet -- waiting in the Pending Actions dashboard.",
    };
  }

  return { status: result.status, message: "Workflow did not suspend as expected." };
}

// ---------- READ TOOLS ----------

export const getRevenueToday = createTool({
  id: "get_revenue_today",
  description: "Get the vendor's total completed booking revenue for today.",
  inputSchema: z.object({}),
  execute: async (_inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    const rows = await runMetric("revenue_today", vendorId);
    return rows[0];
  },
});

export const getRevenueRange = createTool({
  id: "get_revenue_range",
  description: "Get the vendor's total completed booking revenue between two ISO dates (inclusive).",
  inputSchema: z.object({ startDate: z.string(), endDate: z.string() }),
  execute: async (inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    const rows = await runMetric("revenue_range", vendorId, [inputData.startDate, inputData.endDate]);
    return rows[0];
  },
});

export const listTrialUsers = createTool({
  id: "list_trial_users",
  description: "List all users currently on a trial membership for this vendor.",
  inputSchema: z.object({}),
  execute: async (_inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    return runMetric("trial_users", vendorId);
  },
});

export const listActiveMemberships = createTool({
  id: "list_active_memberships",
  description: "List all users with active (paid, non-trial) memberships for this vendor.",
  inputSchema: z.object({}),
  execute: async (_inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    return runMetric("active_memberships", vendorId);
  },
});

export const findMembership = createTool({
  id: "find_membership",
  description: "Find a user's membership record by searching their name or email. Use this to resolve a membership_id before proposing a write action.",
  inputSchema: z.object({ search: z.string() }),
  execute: async (inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    return runMetric("membership_by_user", vendorId, [`%${inputData.search}%`]);
  },
});

// ---------- WRITE TOOLS (never execute directly) ----------

export const proposeTrialExtension = createTool({
  id: "propose_trial_extension",
  description:
    "Propose extending a user's trial by N days. This DOES NOT execute immediately -- it stages the change for vendor approval. Always call find_membership first to get the membership_id and current end_date.",
  inputSchema: z.object({
    membershipId: z.string(),
    days: z.number().int().positive(),
    currentEndDate: z.string().describe("Current end_date (ISO), from find_membership"),
    reason: z.string().describe("Why this change is being made, shown to the vendor for approval"),
  }),
  execute: async (inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    const newEndDate = addDays(inputData.currentEndDate, inputData.days);
    return startApprovalWorkflow({
      vendorId, actionType: "extend_trial", membershipId: inputData.membershipId,
      oldEndDate: inputData.currentEndDate, newEndDate, reason: inputData.reason,
    });
  },
});

export const proposeMembershipDateUpdate = createTool({
  id: "propose_membership_date_update",
  description:
    "Propose updating a user's membership end_date to a specific new date. This DOES NOT execute immediately -- it stages the change for vendor approval. Always call find_membership first.",
  inputSchema: z.object({
    membershipId: z.string(),
    currentEndDate: z.string(),
    newEndDate: z.string(),
    reason: z.string(),
  }),
  execute: async (inputData, { requestContext }) => {
    const vendorId = requireVendorId(requestContext);
    return startApprovalWorkflow({
      vendorId, actionType: "update_membership_date", membershipId: inputData.membershipId,
      oldEndDate: inputData.currentEndDate, newEndDate: inputData.newEndDate, reason: inputData.reason,
    });
  },
});

function addDays(iso: string, days: number) {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
