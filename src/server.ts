import nodeCrypto from 'node:crypto';

// Polyfill the global Web Crypto API for Node 18
if (!globalThis.crypto) {
  Object.defineProperty(globalThis, 'crypto', {
    value: nodeCrypto,
    writable: false,
    configurable: true,
  });
}
import "dotenv/config";
import jwt from 'jsonwebtoken';
import express from "express";
import path from "path";
import { google } from '@ai-sdk/google';
import { getOwnerPool, withVendorScope } from "./db/pg";
import { mastra } from "./mastra/index";
import { RequestContext } from "@mastra/core/di";
import { listPendingActions } from "./actions/propose";
import { getAuditLog } from "./audit/log";
import { logTrace, getTraces, getTraceHealthSummary } from "./llmops/trace";
import { requireVendorAuth, pinVendorIdFromAuth, issueVendorToken, AuthedRequest } from "./auth/vendor-auth";
import { chatRateLimiter, apiRateLimiter } from "./auth/rate-limit";
import bcrypt from "bcryptjs";
import { fileURLToPath } from 'url';

const app = express();
app.use(express.json());
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.static(path.join(__dirname, "../public")));
app.use(express.static(path.join(__dirname, "../public")));

const agent = mastra.getAgent("hobbyfiCopilot");

// Real credential check: vendorId + password verified against a bcrypt
// hash, not just a vendorId exchange. This is the fix for "switching
// vendors is just a dropdown with no auth" -- the dropdown now only
// PICKS which vendor to log in as; a wrong password for that vendor
// still gets rejected.
app.post("/api/login", async (req, res) => {
  const { vendorId, password } = req.body;
  if (!vendorId || !password) return res.status(400).json({ error: "vendorId and password required" });

  const { rows } = await getOwnerPool().query("SELECT id, password_hash FROM vendors WHERE id = $1", [vendorId]);
  const vendor = rows[0];
  // Constant-shape response whether the vendor exists or the password is
  // wrong -- don't let a failed request reveal whether a vendorId is valid.
  // Also guards vendor.password_hash being null (a row created before this
  // column existed) -- bcrypt.compare(pw, null) throws rather than
  // returning false, which would 500 instead of cleanly rejecting.
  if (!vendor || !vendor.password_hash || !(await bcrypt.compare(password, vendor.password_hash))) {
    return res.status(401).json({ error: "Invalid vendor ID or password" });
  }

  res.json({ token: issueVendorToken(vendorId) });
});

app.get("/api/vendors", async (_req, res) => {
  const { rows } = await getOwnerPool().query("SELECT id, name, activity_category FROM vendors");
  res.json(rows);
});

app.get("/api/health", async (_req, res) => {
  try {
    await getOwnerPool().query("SELECT 1");
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "db unreachable" });
  }
});

app.use(requireVendorAuth, pinVendorIdFromAuth);

app.post("/api/chat", chatRateLimiter, async (req: AuthedRequest, res) => {
  const vendorId = req.vendorId!;
  const { message, threadId } = req.body;
  if (!message) return res.status(400).json({ error: "message required" });

  const resolvedThreadId = threadId || `vendor-${vendorId}`;
  const startedAt = Date.now();

  try {
    const result = await agent.generate(
      [{ role: "user", content: message }],
      {
        memory: { thread: resolvedThreadId, resource: vendorId },
        requestContext: new RequestContext([["vendorId", vendorId]]),
      }
    );

    try {
      const anyResult = result as any;
      const toolCalls = (anyResult.toolCalls ?? anyResult.steps?.flatMap((s: any) => s.toolCalls ?? []) ?? []).map(
        (tc: any) => ({
          name: tc.toolName ?? tc.name ?? "unknown",
          args: tc.args ?? {},
          resultSummary: JSON.stringify(tc.result ?? "").slice(0, 200),
        })
      );
      await logTrace({
        vendorId, threadId: resolvedThreadId, userMessage: message, finalReply: result.text,
        toolCalls, latencyMs: Date.now() - startedAt,
        inputTokens: anyResult.usage?.promptTokens, outputTokens: anyResult.usage?.completionTokens,
        status: "ok",
      });
    } catch (traceErr) {
      console.error("Trace logging failed (non-fatal):", traceErr);
    }

    res.json({ reply: result.text });
  } catch (err: any) {
    console.error(err);
    try {
      await logTrace({
        vendorId, threadId: resolvedThreadId, userMessage: message, finalReply: "",
        toolCalls: [], latencyMs: Date.now() - startedAt, status: "error", errorMessage: err.message,
      });
    } catch {}
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/vendors/:vendorId/pending-actions", apiRateLimiter, async (req: AuthedRequest, res) => {
  if (req.params.vendorId !== req.vendorId) return res.status(403).json({ error: "Cannot access another vendor's data" });
  res.json(await listPendingActions(req.vendorId!));
});

app.post("/api/pending-actions/:id/decide", apiRateLimiter, async (req: AuthedRequest, res) => {
  try {
    const { decision } = req.body;
    if (decision !== "approved" && decision !== "rejected") {
      return res.status(400).json({ error: "decision must be 'approved' or 'rejected'" });
    }

    const vendorId = req.vendorId!;
    const action = await withVendorScope(vendorId, async (client) => {
      const { rows } = await client.query(
        `SELECT vendor_id, status, workflow_run_id FROM pending_actions WHERE id = $1`,
        [req.params.id]
      );
      return rows[0];
    });
    if (!action) return res.status(404).json({ error: "Pending action not found" });
    if (action.vendor_id !== vendorId) return res.status(403).json({ error: "Cannot decide on another vendor's action" });

    // Idempotency: RLS already guarantees this row belongs to this vendor;
    // this check guarantees a double-clicked Approve doesn't resume twice.
    if (action.status !== "pending") {
      return res.json({ status: action.status, message: `Already decided (${action.status}) -- ignoring duplicate request.`, idempotent: true });
    }
    if (!action.workflow_run_id) return res.status(404).json({ error: "No suspended workflow found for this action" });

    const workflow = mastra.getWorkflow("approvalWorkflow" as any);
    const run = await workflow.createRun({ runId: action.workflow_run_id });
    const result = await run.resume({ resumeData: { decision, decidedBy: vendorId } });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/vendors/:vendorId/audit-log", apiRateLimiter, async (req: AuthedRequest, res) => {
  if (req.params.vendorId !== req.vendorId) return res.status(403).json({ error: "Cannot access another vendor's data" });
  res.json(await getAuditLog(req.vendorId!));
});

app.get("/api/vendors/:vendorId/traces", apiRateLimiter, async (req: AuthedRequest, res) => {
  if (req.params.vendorId !== req.vendorId) return res.status(403).json({ error: "Cannot access another vendor's data" });
  res.json(await getTraces(req.vendorId!));
});

app.get("/api/vendors/:vendorId/health", apiRateLimiter, async (req: AuthedRequest, res) => {
  if (req.params.vendorId !== req.vendorId) return res.status(403).json({ error: "Cannot access another vendor's data" });
  res.json(await getTraceHealthSummary(req.vendorId!));
});

// Express 5 auto-forwards rejected promises from async route handlers to
// error middleware -- but without one defined, its default handler sends
// an HTML stack trace, not JSON. That's exactly what broke the frontend:
// res.json() on the client throws when the response isn't valid JSON,
// and doLogin() had no try/catch, so the failure was silent and the
// button looked unresponsive. This ensures every error path is JSON.
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: err.message || "Internal server error" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`HobbyFi Copilot demo running on http://localhost:${PORT}`));
