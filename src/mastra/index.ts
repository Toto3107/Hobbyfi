import { Mastra } from "@mastra/core";
import { PostgresStore } from "@mastra/pg";
import { createHobbyFiAgent } from "./agent";
import { approvalWorkflow } from "../actions/approval-workflow";

// PostgresStore persists suspended workflow snapshots (Mastra manages its
// own internal tables here, separate from the RLS-protected business
// tables in schema.sql). This replaced LibSQLStore (a local file) so that:
// (a) multiple server instances share one workflow-state store -- a
//     process behind a load balancer can resume a run suspended by a
//     different process, and
// (b) workflow storage sits in the same durable, backed-up Postgres
//     instance as everything else, not a separate file to operationally track.
//
// Uses DATABASE_OWNER_URL (not the RLS-locked hobbyfi_app role) because
// Mastra needs CREATE TABLE rights to manage its own schema on first run.
const storage = new PostgresStore({
  id: "hobbyfi-workflow-storage",
  connectionString: process.env.DATABASE_OWNER_URL || process.env.DATABASE_URL!,
});

export const mastra: Mastra = new Mastra({
  agents: { hobbyfiCopilot: createHobbyFiAgent() },
  workflows: { approvalWorkflow },
  storage,
});
