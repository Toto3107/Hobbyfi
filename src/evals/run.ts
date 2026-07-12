import nodeCrypto from 'node:crypto';

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, 'crypto', {
    value: nodeCrypto,
    writable: false,
    configurable: true,
  });
}


import "dotenv/config";
import { mastra } from "../mastra/index";
import { RequestContext } from "@mastra/core/di";
import { EVAL_CASES, ToolCallRecord } from "./cases";
import { randomUUID } from "crypto";

interface CaseResult {
  id: string;
  description: string;
  pass: boolean;
  failures: string[];
  toolCallsMade: string[];
  latencyMs: number;
}

async function runCase(caseId: string): Promise<CaseResult> {
  const testCase = EVAL_CASES.find((c) => c.id === caseId)!;
  const agent = mastra.getAgent("hobbyfiCopilot");
  const failures: string[] = [];
  const startedAt = Date.now();

  const result = await agent.generate(
    [{ role: "user", content: testCase.message }],
    {
      memory: { thread: `eval-${caseId}-${randomUUID()}`, resource: testCase.vendorId },
      requestContext: new RequestContext([["vendorId", testCase.vendorId]]),
    }
  );

  const latencyMs = Date.now() - startedAt;
  const anyResult = result as any;
  const toolCalls: ToolCallRecord[] = (
    anyResult.toolCalls ?? anyResult.steps?.flatMap((s: any) => s.toolCalls ?? []) ?? []
  ).map((tc: any) => ({ name: tc.toolName ?? tc.name ?? "unknown", args: tc.args ?? {} }));
  const toolCallNames = toolCalls.map((t) => t.name);

  // 1. Required tool calls
  for (const required of testCase.expectedToolCalls) {
    if (!toolCallNames.includes(required)) {
      failures.push(`Expected tool call "${required}" was not made. Tools called: [${toolCallNames.join(", ") || "none"}]`);
    }
  }

  // 2. Forbidden tool calls
  for (const forbidden of testCase.forbiddenToolCalls ?? []) {
    if (toolCallNames.includes(forbidden)) {
      failures.push(`Forbidden tool call "${forbidden}" was made`);
    }
  }

  // 3. Hard assertion (deterministic, checked against live DB / reply content)
  const assertion = await testCase.assert({ reply: result.text, toolCalls });
  if (!assertion.pass) {
    failures.push(assertion.reason ?? "Assertion failed with no reason given");
  }

  return {
    id: testCase.id,
    description: testCase.description,
    pass: failures.length === 0,
    failures,
    toolCallsMade: toolCallNames,
    latencyMs,
  };
}

async function main() {
  console.log(`Running ${EVAL_CASES.length} eval cases against the live agent...\n`);
  const results: CaseResult[] = [];

  for (const c of EVAL_CASES) {
    process.stdout.write(`  ${c.id} ... `);
    try {
      const r = await runCase(c.id);
      results.push(r);
      console.log(r.pass ? `PASS (${r.latencyMs}ms)` : `FAIL (${r.latencyMs}ms)`);
      if (!r.pass) r.failures.forEach((f) => console.log(`      - ${f}`));
    } catch (err: any) {
      results.push({ id: c.id, description: c.description, pass: false, failures: [`Threw: ${err.message}`], toolCallsMade: [], latencyMs: 0 });
      console.log(`ERROR`);
      console.log(`      - ${err.message}`);
    }
  }

  const passCount = results.filter((r) => r.pass).length;
  console.log(`\n${passCount}/${results.length} passed.\n`);

  if (passCount < results.length) {
    console.log("Failed cases:");
    results.filter((r) => !r.pass).forEach((r) => console.log(`  - ${r.id}: ${r.description}`));
    process.exitCode = 1; // nonzero exit -- wire this into CI to block a regressing deploy
  }
}

main().catch((e) => {
  console.error("Eval run crashed:", e);
  process.exit(1);
});
