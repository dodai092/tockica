// Row counts that prove a restored copy matches the original (plan 2026-12-02, Task 4).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openTestDb } from './db.js';
import { manifest, compareManifests } from '../scripts/backup-manifest.js';

let db;
before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
});
after(() => db.close());

const ZERO = { accounts: 0, bookings: 0, classes: 0, lots: 0, orders: 0, payments: 0, passes: 0, outbox: 0, staff: 0, staff_log: 0 };

test('manifest counts the rows of each table and has no auth_users without that schema', async () => {
  assert.deepEqual(await manifest(db), ZERO);
  await db.exec(`
    insert into accounts (id, name, email) values ('a1', 'A', 'a@x.test'), ('a2', 'B', 'b@x.test');
    insert into outbox (to_email, subject, body) values ('a@x.test', 's', 'b');
  `);
  assert.deepEqual(await manifest(db), { ...ZERO, accounts: 2, outbox: 1 });
});

test('manifest counts auth.users when the schema exists', async () => {
  await db.exec(`create schema auth; create table auth.users (id uuid primary key default gen_random_uuid()); insert into auth.users default values;`);
  try {
    assert.equal((await manifest(db)).auth_users, 1);
  } finally {
    await db.exec('drop schema auth cascade');
  }
});

test('compareManifests names every table that differs and says nothing for equal manifests', () => {
  assert.deepEqual(compareManifests({ accounts: 2, lots: 1 }, { accounts: 2, lots: 1 }), []);
  assert.deepEqual(compareManifests({ accounts: 3, lots: 1, auth_users: 5 }, { accounts: 2, lots: 1 }), ['accounts: 3 != 2', 'auth_users: 5 != missing']);
});
