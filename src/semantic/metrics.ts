/**
 * HobbyFi Semantic Layer -- the ONLY place SQL is written for reads.
 * Claude never sees or generates SQL; it calls named tools, which call
 * these named metrics. Every query still filters by vendor_id explicitly
 * (defense in depth) even though Postgres RLS would block cross-vendor
 * rows anyway if that filter were ever forgotten.
 */
export const METRICS = {
  revenue_today: {
    sql: `SELECT COALESCE(SUM(amount), 0)::numeric AS revenue
          FROM bookings
          WHERE vendor_id = $1 AND status = 'completed' AND booked_at = CURRENT_DATE`,
  },
  revenue_range: {
    sql: `SELECT COALESCE(SUM(amount), 0)::numeric AS revenue
          FROM bookings
          WHERE vendor_id = $1 AND status = 'completed'
            AND booked_at BETWEEN $2::date AND $3::date`,
  },
  trial_users: {
    sql: `SELECT m.id AS membership_id, u.name, u.email, m.start_date, m.end_date, v.activity_category
          FROM memberships m
          JOIN users u ON u.id = m.user_id
          JOIN vendors v ON v.id = m.vendor_id
          WHERE m.vendor_id = $1 AND m.status = 'trial'`,
  },
  active_memberships: {
    sql: `SELECT m.id AS membership_id, u.name, u.email, m.plan, m.start_date, m.end_date
          FROM memberships m
          JOIN users u ON u.id = m.user_id
          WHERE m.vendor_id = $1 AND m.status = 'active'`,
  },
  membership_by_user: {
    sql: `SELECT m.id AS membership_id, u.id AS user_id, u.name, u.email, m.plan, m.status, m.start_date, m.end_date
          FROM memberships m
          JOIN users u ON u.id = m.user_id
          WHERE m.vendor_id = $1 AND (u.name ILIKE $2 OR u.email ILIKE $2)`,
  },
} as const;

export type MetricName = keyof typeof METRICS;
