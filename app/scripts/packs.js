// Loads the price list into the packs table. Needs app/.env (database URL).
//   npm run packs
// Reads packs.json next to this file. Adds new packs and updates the others by id, never deletes. One pack with a
// missing length or price refuses the whole list, so nothing is half loaded.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from '../server/db/pool.js';
import { inTransaction } from '../server/db/tx.js';

export async function upsertPacks(db, packs) {
  const gaps = packs.filter((p) => !Number.isInteger(p.validDays) || !Number.isInteger(p.priceCents)).map((p) => p.id);
  if (gaps.length) throw new Error(`No validDays or priceCents for: ${gaps.join(', ')}. Nothing was written.`);
  await inTransaction(db, async (tx) => {
    for (const p of packs) {
      await tx.query(
        `insert into packs (id, name, price_cents, classes, valid_days, intro) values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set name = $2, price_cents = $3, classes = $4, valid_days = $5, intro = $6, active = true`,
        [p.id, p.name, p.priceCents, p.classes, p.validDays, p.intro]
      );
    }
  });
  return packs.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.env.DATABASE_URL) throw new Error('Missing in app/.env: DATABASE_URL');
    const list = JSON.parse(readFileSync(new URL('./packs.json', import.meta.url), 'utf8'));
    console.log(`${await upsertPacks(getPool(), list)} packs loaded.`);
  } catch (e) {
    console.error(`Failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
