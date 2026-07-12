-- Run as hobbyfi_owner (superuser/owner role, has BYPASSRLS by default)
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hobbyfi_app') THEN
    CREATE ROLE hobbyfi_app LOGIN PASSWORD 'app_pw';
  END IF;
END $$;
GRANT CONNECT ON DATABASE hobbyfi TO hobbyfi_app;

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  activity_category TEXT NOT NULL,
  password_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  booked_at DATE NOT NULL,
  amount NUMERIC NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_actions (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  action_type TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id TEXT NOT NULL,
  diff_json JSONB NOT NULL,
  reason TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  workflow_run_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);

-- Immutable audit log: no UPDATE/DELETE grant given below, INSERT-only from
-- the app role. Compliance-grade logs must not be editable after the fact.
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  detail_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS traces (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  thread_id TEXT NOT NULL,
  user_message TEXT NOT NULL,
  final_reply TEXT NOT NULL,
  tool_calls_json JSONB NOT NULL,
  latency_ms INTEGER NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memberships_vendor_status ON memberships(vendor_id, status);
CREATE INDEX IF NOT EXISTS idx_memberships_vendor_user ON memberships(vendor_id, user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_vendor_date_status ON bookings(vendor_id, booked_at, status);
CREATE INDEX IF NOT EXISTS idx_pending_actions_vendor_status ON pending_actions(vendor_id, status);
CREATE INDEX IF NOT EXISTS idx_audit_log_vendor_created ON audit_log(vendor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_traces_vendor_created ON traces(vendor_id, created_at DESC);

-- ---------- ROW LEVEL SECURITY ----------
-- hobbyfi_app has no BYPASSRLS: even a forgotten WHERE clause or a raw SQL
-- bug in application code physically cannot return another vendor's rows.
-- Policy fails CLOSED: current_setting() unset -> vendor_id = NULL -> no match.

ALTER TABLE memberships     ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings        ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log       ENABLE ROW LEVEL SECURITY;
ALTER TABLE traces          ENABLE ROW LEVEL SECURITY;

-- FORCE so even the table owner is bound by RLS (defense in depth --
-- without FORCE, RLS is silently skipped for the owning role).
ALTER TABLE memberships     FORCE ROW LEVEL SECURITY;
ALTER TABLE bookings        FORCE ROW LEVEL SECURITY;
ALTER TABLE pending_actions FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log       FORCE ROW LEVEL SECURITY;
ALTER TABLE traces          FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vendor_isolation ON memberships;
DROP POLICY IF EXISTS vendor_isolation ON bookings;
DROP POLICY IF EXISTS vendor_isolation ON pending_actions;
DROP POLICY IF EXISTS vendor_isolation ON audit_log;
DROP POLICY IF EXISTS vendor_isolation ON traces;

CREATE POLICY vendor_isolation ON memberships
  USING (vendor_id = current_setting('app.vendor_id', true));
CREATE POLICY vendor_isolation ON bookings
  USING (vendor_id = current_setting('app.vendor_id', true));
CREATE POLICY vendor_isolation ON pending_actions
  USING (vendor_id = current_setting('app.vendor_id', true));
CREATE POLICY vendor_isolation ON audit_log
  USING (vendor_id = current_setting('app.vendor_id', true))
  WITH CHECK (vendor_id = current_setting('app.vendor_id', true));
CREATE POLICY vendor_isolation ON traces
  USING (vendor_id = current_setting('app.vendor_id', true));

GRANT SELECT, INSERT, UPDATE ON memberships, bookings, pending_actions, traces TO hobbyfi_app;
GRANT SELECT, INSERT ON audit_log TO hobbyfi_app; -- no UPDATE/DELETE: append-only
GRANT SELECT ON vendors, users TO hobbyfi_app;
