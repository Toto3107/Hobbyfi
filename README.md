# HobbyFi Copilot — Demo

AI assistant for the HobbyFi vendor portal. Read questions are answered live from a
governed semantic layer; write requests (extend trial, change membership date) are
staged for vendor approval and never executed directly by the AI.

## Run it

```bash
npm install
cp .env.example .env   # add ANTHROPIC_API_KEY and (optionally) JWT_SECRET
npm run seed            # creates data/hobbyfi.db with mock vendors/users/trials/bookings
npm run dev              # starts server on http://localhost:3000
```

Open http://localhost:3000 — log in with a demo vendor + password (printed by `npm run seed`, e.g. `v1` / `badminton123`)
(a stand-in for a real login flow) and attaches the resulting token to every subsequent request.

## Security model (read this before treating this as production-ready)

| Concern | How it's handled | File |
|---|---|---|
| Authentication | JWT issued per vendor, password-verified via bcrypt in `/api/login`, then checked on every route | `src/auth/vendor-auth.ts` |
| Cross-vendor access | `vendorId` comes ONLY from the verified token — request body/URL params are ignored for authorization | `src/server.ts`, `src/mastra/tools.ts` |
| Tool-level isolation | Tool schemas don't accept `vendorId` as an LLM-fillable parameter at all — it's injected via Mastra's `requestContext`, a channel the model can't write to | `src/mastra/tools.ts` |
| Rate limiting | Per-vendor (not per-IP) limits: 15 chat messages/min, 120 API calls/min | `src/auth/rate-limit.ts` |
| Idempotency | Approving/rejecting an already-decided action is a no-op, not a duplicate execution or error | `src/server.ts` (`/decide` route) |

`/api/login` checks vendorId + password (bcrypt-hashed) before issuing a token -- the vendor dropdown alone grants nothing
has to establish identity first. In production this is replaced entirely by the portal's real login/SSO flow.

Still open (see `HobbyFi_Copilot_Decisions_and_Gaps.docx` for the full list): SQLite instead of Postgres+RLS,
no eval suite, single-stage approval only.

## Try asking

- "What's my revenue today?"
- "List trial users"
- "Extend Rahul Mehta's trial by 7 days" → shows up in Pending Actions, unapproved
- Approve it in the dashboard → membership end_date actually updates, audit log records it

## Where the guardrails live

| Guardrail | File |
|---|---|
| Vendor-scoped reads, named-metric-only (no raw SQL from LLM) | `src/semantic/metrics.ts`, `src/query/engine.ts` |
| Allowlisted write action types | `src/actions/propose.ts` |
| No direct writes — everything stages first | `src/actions/propose.ts` (`proposeAction`) |
| Deterministic executor, only runs post-approval, no LLM involved | `src/actions/executor.ts` |
| Immutable audit trail of every read + write | `src/audit/log.ts` |
| Agent's system prompt + tool boundaries | `src/mastra/agent.ts`, `src/mastra/tools.ts` |

## Architecture

```
Vendor chat UI (public/index.html)
      │
      ▼
Mastra Agent (Claude) ── Memory (per-vendor thread)
      │
      ├── READ tools ──▶ semantic layer (metrics.ts) ──▶ SQLite (vendor-scoped)
      │
      └── WRITE tools ──▶ proposeAction() ──▶ pending_actions table
                              │
                        vendor approves/rejects (dashboard)
                              │
                        decideAction() ──▶ deterministic executor ──▶ DB write
                              │
                        audit_log (every step)
```

Demo uses SQLite for simplicity; the query engine and executor are the only two
files that would need to swap to a real Postgres connection (with row-level
security policies) for production.
