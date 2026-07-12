import { withVendorScope } from "../db/pg";
import { METRICS, MetricName } from "../semantic/metrics";
import { logAudit } from "../audit/log";

/**
 * Runs a pre-approved metric inside a vendor-scoped transaction.
 * withVendorScope sets app.vendor_id via SET LOCAL, so Postgres RLS
 * enforces isolation at the database layer -- this is now defense in
 * depth, not the only line of defense (that was the old SQLite gap).
 */
export async function runMetric(metricName: MetricName, vendorId: string, params: (string | number)[] = []) {
  const metric = METRICS[metricName];
  if (!metric) throw new Error(`Unknown metric: ${metricName}. Only pre-approved metrics can be queried.`);

  const rows = await withVendorScope(vendorId, async (client) => {
    const result = await client.query(metric.sql, [vendorId, ...params]);
    return result.rows;
  });

  await logAudit({
    vendorId,
    actor: "agent",
    eventType: "read_query",
    detail: { metric: metricName, params, rowCount: rows.length },
  });

  return rows;
}
