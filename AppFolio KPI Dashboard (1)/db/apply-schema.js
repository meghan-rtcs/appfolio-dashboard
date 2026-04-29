/* Apply schema.sql to the connected Replit Postgres database. */
import 'dotenv/config';
import fs from 'node:fs';
import pg from 'pg';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('Missing DATABASE_URL'); process.exit(1); }
const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
});

const sql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
try {
  await pool.query(sql);
  console.log('✓ Schema applied.');
} catch (err) {
  console.error('✗ Failed:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
