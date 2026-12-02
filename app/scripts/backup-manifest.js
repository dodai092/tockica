// Row counts of the tables that matter, to check a restored database against the one it was dumped from
// (plan 2026-12-02, Task 4). The backup workflow stores the manifest next to each dump.
//   npm run manifest   prints the manifest of the database in app/.env as JSON
import { pathToFileURL } from 'node:url';

const TABLES = ['accounts', 'bookings', 'classes', 'lots', 'orders', 'payments', 'passes', 'outbox', 'staff', 'staff_log'];

export async function manifest(db) {
  const counts = {};
  for (const t of TABLES) counts[t] = (await db.query(`select count(*)::int as n from ${t}`)).rows[0].n;
  // The login users live in Supabase's own schema, so a database without it (the tests) has none to count.
  if ((await db.query(`select to_regclass('auth.users') as t`)).rows[0].t) {
    counts.auth_users = (await db.query('select count(*)::int as n from auth.users')).rows[0].n;
  }
  return counts;
}

/** One line per table whose count differs, for example "accounts: 120 != 119". Empty when they match. */
export function compareManifests(live, restored) {
  return [...new Set([...Object.keys(live), ...Object.keys(restored)])]
    .sort()
    .filter((k) => live[k] !== restored[k])
    .map((k) => `${k}: ${live[k] ?? 'missing'} != ${restored[k] ?? 'missing'}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { getPool, closePool } = await import('../server/db/pool.js');
  const db = getPool();
  if (!db) {
    console.error('No DATABASE_URL');
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(await manifest(db), null, 2));
    } finally {
      await closePool();
    }
  }
}
