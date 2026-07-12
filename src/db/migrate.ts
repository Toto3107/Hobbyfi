import "dotenv/config";
import fs from "fs";
import path from "path";
import { getOwnerPool } from "./pg";
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  const pool = getOwnerPool();
  await pool.query(sql);
  console.log("Schema + RLS policies applied.");
  await pool.end();
}

main().catch((e) => {
  console.error("Migration failed:", e);
  process.exit(1);
});
