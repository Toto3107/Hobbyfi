import { createWorkflow, createStep } from "@mastra/core/workflows";
import { z } from "zod";
import { proposeAction, ActionType } from "./propose";
import { decideAction } from "./executor";

/**
 * This is the REAL suspend/resume implementation, replacing the manual
 * "insert row, poll dashboard, call decideAction directly" flow.
 *
 * How it maps to Mastra's primitives (see suspendSchema/resumeSchema docs):
 * - execute() runs with no resumeData the first time -> it stages the diff
 *   in pending_actions and calls suspend(), which persists a snapshot of
 *   this exact execution state to storage (LibSQL) and returns control.
 * - The workflow run is now paused indefinitely -- it survives server
 *   restarts, because the snapshot lives in storage, not memory.
 * - When the vendor approves/rejects in the dashboard, the API calls
 *   run.resume({ resumeData: { decision } }), which re-enters this same
 *   execute() function, this time with resumeData populated, and the
 *   deterministic executor applies (or discards) the change.
 */

const approvalSuspendSchema = z.object({
  pendingActionId: z.string(),
});

const approvalResumeSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  decidedBy: z.string().default("vendor"),
});

const requestApprovalStep = createStep({
  id: "request-approval",
  inputSchema: z.object({
    vendorId: z.string(),
    actionType: z.custom<ActionType>(),
    membershipId: z.string(),
    oldEndDate: z.string(),
    newEndDate: z.string(),
    reason: z.string(),
    idempotencyKey: z.string().optional(),
  }),
  outputSchema: z.object({
    status: z.enum(["executed", "rejected"]),
    pendingActionId: z.string(),
  }),
  suspendSchema: approvalSuspendSchema,
  resumeSchema: approvalResumeSchema,
  execute: async ({ inputData, resumeData, suspendData, suspend }) => {
    if (!resumeData) {
      // First pass (resumeData is undefined): stage the diff, then pause here.
      // The object we pass to suspend() becomes suspendData on the resumed call.
      const proposal = await proposeAction(inputData);
      return suspend({ pendingActionId: proposal.pendingActionId });
    }

    // Resumed pass: a human decision has arrived (resumeData.decision).
    // suspendData carries the pendingActionId we stored on suspend, so we
    // don't need any separate lookup table to reconnect them.
    const result = await decideAction(inputData.vendorId, suspendData!.pendingActionId, resumeData.decision, resumeData.decidedBy);
    return {
      status: result.status === "executed" ? "executed" : "rejected",
      pendingActionId: suspendData!.pendingActionId,
    };
  },
});

export const approvalWorkflow = createWorkflow({
  id: "membership-write-approval",
  inputSchema: requestApprovalStep.inputSchema,
  outputSchema: requestApprovalStep.outputSchema,
})
  .then(requestApprovalStep)
  .commit();
