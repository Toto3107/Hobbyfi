import { randomUUID } from "crypto";
import { withVendorScope } from "../db/pg";

export interface ToolCallSummary {
  name: string;
  args: Record<string, unknown>;
  resultSummary: string; // truncated result, not the full payload
}

export async function logTrace(entry: {
  vendorId: string;
  threadId: string;
  userMessage: string;
  finalReply: string;
  toolCalls: ToolCallSummary[];
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  status: "ok" | "error";
  errorMessage?: string;
}) {
  await withVendorScope(entry.vendorId, (client) =>
    client.query(
      `INSERT INTO traces
        (id, vendor_id, thread_id, user_message, final_reply, tool_calls_json,
         latency_ms, input_tokens, output_tokens, status, error_message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now())`,
      [
        randomUUID(), entry.vendorId, entry.threadId, entry.userMessage, entry.finalReply,
        JSON.stringify(entry.toolCalls), entry.latencyMs, entry.inputTokens ?? null,
        entry.outputTokens ?? null, entry.status, entry.errorMessage ?? null,
      ]
    )
  );
}

export async function getTraces(vendorId: string, limit = 50) {
  return withVendorScope(vendorId, async (client) => {
    const { rows } = await client.query(
      `SELECT id, thread_id, user_message, final_reply, tool_calls_json,
              latency_ms, input_tokens, output_tokens, status, error_message, created_at
       FROM traces WHERE vendor_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [vendorId, limit]
    );
    return rows;
  });
}

export async function getTraceHealthSummary(vendorId: string, windowSize = 50) {
  const rows = await withVendorScope(vendorId, async (client) => {
    const res = await client.query(
      `SELECT latency_ms, status, tool_calls_json FROM traces
       WHERE vendor_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [vendorId, windowSize]
    );
    return res.rows as { latency_ms: number; status: string; tool_calls_json: unknown }[];
  });

  if (rows.length === 0) return null;

  const errorCount = rows.filter((r) => r.status === "error").length;
  const avgLatency = rows.reduce((sum, r) => sum + r.latency_ms, 0) / rows.length;
  const zeroToolCallCount = rows.filter((r) => (r.tool_calls_json as unknown[]).length === 0).length;

  return {
    sampleSize: rows.length,
    errorRate: errorCount / rows.length,
    avgLatencyMs: Math.round(avgLatency),
    zeroToolCallRate: zeroToolCallCount / rows.length,
  };
}
