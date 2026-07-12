import "dotenv/config";
import { getOwnerPool } from "./pg";
import bcrypt from "bcryptjs";
import { fileURLToPath } from 'url';

// Uses the OWNER pool deliberately -- seeding fixture data across all three
// vendors in one script means writing rows whose vendor_id won't match any
// single SET LOCAL app.vendor_id value. RLS would block that (correctly).
// The owner role bypasses RLS for exactly this kind of admin/fixture task.

const DEMO_PASSWORDS: Record<string, string> = {
  v1: "badminton123",
  v2: "yoga123",
  v3: "gym123",
};

export async function seed() {
  const pool = getOwnerPool();
  const { rows } = await pool.query("SELECT COUNT(*)::int AS c FROM vendors");
  if (rows[0].c > 0) {
    console.log("Already seeded, skipping.");
    return;
  }

  const hash = (pw: string) => bcrypt.hashSync(pw, 10);
  await pool.query(
    `INSERT INTO vendors (id, name, activity_category, password_hash) VALUES
     ('v1', 'Smash Court Badminton Academy', 'badminton', $1),
     ('v2', 'Zenflow Yoga Studio', 'yoga', $2),
     ('v3', 'PulseFit Gym', 'gym', $3)`,
    [hash(DEMO_PASSWORDS.v1), hash(DEMO_PASSWORDS.v2), hash(DEMO_PASSWORDS.v3)]
  );

  await pool.query(
    `INSERT INTO users (id, name, email) VALUES
     ('u1', 'Rahul Mehta', 'rahul@example.com'),
     ('u2', 'Ananya Rao', 'ananya@example.com'),
     ('u3', 'Karan Singh', 'karan@example.com'),
     ('u4', 'Priya Nair', 'priya@example.com'),
     ('u5', 'Vikram Joshi', 'vikram@example.com'),
     ('u6', 'Sneha Kapoor', 'sneha@example.com')`
  );

  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const daysFromNow = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return iso(d);
  };
  const daysAgo = (n: number) => daysFromNow(-n);

  await pool.query(
    `INSERT INTO memberships (id, vendor_id, user_id, plan, status, start_date, end_date) VALUES
     ('m1','v1','u1','trial','trial',$1,$2),
     ('m2','v1','u2','trial','trial',$3,$4),
     ('m3','v1','u3','monthly','active',$5,$6),
     ('m4','v2','u4','trial','trial',$7,$8),
     ('m5','v2','u5','annual','active',$9,$10),
     ('m6','v3','u6','quarterly','active',$11,$12)`,
    [
      daysAgo(3), daysFromNow(4),
      daysAgo(6), daysFromNow(1),
      daysAgo(10), daysFromNow(20),
      daysAgo(2), daysFromNow(5),
      daysAgo(40), daysFromNow(325),
      daysAgo(15), daysFromNow(75),
    ]
  );

  const today = iso(new Date());
  await pool.query(
    `INSERT INTO bookings (id, vendor_id, user_id, booked_at, amount, status) VALUES
     ('b1','v1','u1',$1,500,'completed'),
     ('b2','v1','u3',$1,1200,'completed'),
     ('b3','v1','u2',$2,500,'completed'),
     ('b4','v2','u4',$1,800,'completed'),
     ('b5','v2','u5',$1,300,'refunded'),
     ('b6','v3','u6',$2,2000,'completed')`,
    [today, daysAgo(2)]
  );

  console.log("Seeded HobbyFi demo data.");
  console.log("Demo login credentials:");
  Object.entries(DEMO_PASSWORDS).forEach(([id, pw]) => console.log(`  vendorId=${id}  password=${pw}`));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seed()
    .then(() => getOwnerPool().end())
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
