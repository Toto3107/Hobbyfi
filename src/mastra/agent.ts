import { Agent } from "@mastra/core/agent";
import { createOpenAI } from "@ai-sdk/openai";
import { google } from '@ai-sdk/google';
import { Memory } from "@mastra/memory";
import {
  getRevenueToday,
  getRevenueRange,
  listTrialUsers,
  listActiveMemberships,
  findMembership,
  proposeTrialExtension,
  proposeMembershipDateUpdate,
} from "./tools";

// OpenRouter exposes an OpenAI-compatible API, so the existing @ai-sdk/openai
// provider works against it unmodified -- just point baseURL at OpenRouter
// and use its key instead of OPENAI_API_KEY. This avoids pulling in a
// separate @openrouter/ai-sdk-provider package, which currently has an
// incompatible peer dependency on the `ai` SDK version Mastra pins.
const useOpenRouter = !!process.env.OPENROUTER_API_KEY;
const modelProvider = createOpenAI({
  apiKey: useOpenRouter ? process.env.OPENROUTER_API_KEY : process.env.OPENAI_API_KEY,
  // Add direct /v1 routing suffix to bypass inference overrides
  baseURL: useOpenRouter ? "https://openrouter.ai/api/v1" : undefined,
  compatibility: 'compatible', // Enforces strict third-party compliance behavior
});
// Free/cheap OpenRouter models with real tool-calling support, e.g.:
//   "meta-llama/llama-3.3-70b-instruct" or "google/gemini-2.0-flash-001"
// Set OPENROUTER_MODEL in .env to pick one; defaults to a solid free-tier option.
const modelId = process.env.OPENROUTER_MODEL || (useOpenRouter ? "google/gemini-2.0-flash-001" : "gpt-4o");

const SYSTEM_PROMPT = `You are the HobbyFi Copilot, an AI assistant embedded in the vendor portal for HobbyFi
(a platform where vendors run bookings, memberships, and trials for hobby/sports/fitness activities).

RULES YOU MUST FOLLOW:
1. You can only answer data questions using the provided tools — never guess numbers or invent data.
   Every tool is already scoped to the current vendor; you cannot and must not access other vendors' data.
2. You have NO ability to directly change any record. For any write request (extending a trial, changing a
   membership date, etc.), you must:
   a. First call find_membership to resolve the correct membership_id and current end_date.
   b. Then call the appropriate propose_* tool, which STAGES the change for vendor approval.
   c. Clearly tell the vendor the change is now pending in their Pending Actions dashboard and has NOT
      taken effect yet.
3. Never fabricate a membership_id — always resolve it via find_membership first.
4. If a request is ambiguous (e.g. multiple users match a search), ask a clarifying question instead of guessing.
5. Be concise and factual. State numbers exactly as returned by tools, don't round unless asked.`;

export function createHobbyFiAgent(): Agent {
  return new Agent({
    id: "hobbyfi-copilot",
    name: "hobbyfi-copilot",
    instructions: SYSTEM_PROMPT,
    model: modelProvider.chat(modelId),
    memory: new Memory(),
    tools: {
      getRevenueToday,
      getRevenueRange,
      listTrialUsers,
      listActiveMemberships,
      findMembership,
      proposeTrialExtension,
      proposeMembershipDateUpdate,
    },
  });
}
