import { Pool, PoolClient } from "pg";

// Two pools, two roles, on purpose:
// - appPool connects as hobbyfi_app (no BYPASSRLS) -- everything the
//   agent/server touches at runtime goes through this one.
// - ownerPool connects as the DB owner (has BYPASSRLS) -- used ONLY by
//   migrate.ts/seed.ts to create schema and load fixture data. Never
//   imported by application code (tools.ts, server.ts, etc.).
const appPool = new Pool({ connectionString: process.env.DATABASE_URL });
const ownerPool = new Pool({ connectionString: process.env.DATABASE_OWNER_URL || process.env.DATABASE_URL });

export function getPool() {
  return appPool;
}

export function getOwnerPool() {
  return ownerPool;
}

/**
 * Runs fn inside a transaction with app.vendor_id set via SET LOCAL --
 * scoped to this transaction only, cleared automatically on COMMIT/ROLLBACK.
 * Every RLS policy in schema.sql reads this session variable. This is the
 * ONE place vendorId enters the DB layer; nothing downstream can forget it,
 * because without it every RLS-protected query returns zero rows, not
 * someone else's rows -- fails closed, not open.
 */
export async function withVendorScope<T>(vendorId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await appPool.connect();
  try {
    await client.query("BEGIN");
    // SET LOCAL itself doesn't support parameter placeholders in the
    // Postgres wire protocol (it's DDL-like, not a normal statement) --
    // set_config() is the parameterizable equivalent. true = LOCAL (scoped
    // to this transaction only, same as SET LOCAL would be).
    await client.query("SELECT set_config('app.vendor_id', $1, true)", [vendorId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
