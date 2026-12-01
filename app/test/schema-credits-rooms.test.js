// Migration 013: lots and packs belong to a room, orders to a seller, packs bought early count from the first class day,
// and Multisport is gone. Also what the rules get to read: the account's paid passes and that day.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openTestDb } from './db.js';
import { runInStore } from '../server/db/unit-of-work.js';

let db;
before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
  await db.exec(`
    insert into accounts (id, name, email) values ('acc_1', 'A', 'a@example.com'), ('acc_2', 'B', 'b@example.com');
    insert into packs (id, name, price_cents, classes, valid_days) values ('pk_5', '5 dolazaka', 6500, 5, 45);
    insert into lots (id, account_id, pack_id, expires_at, remaining, origin) values ('lot_1', 'acc_1', 'pk_5', '2027-03-01T00:00:00Z', 5, 'purchase');
    insert into orders (id, account_id, product_kind, pack_id, amount_cents, expires_at) values ('ord_1', 'acc_1', 'pack', 'pk_5', 6500, '2027-01-01T00:00:00Z');
    insert into passes (id, account_id, valid_from, valid_to, price_cents, paid_on) values
      ('pass_paid', 'acc_1', '2027-01-07', '2027-02-05', 9900, '2026-12-20'),
      ('pass_unpaid', 'acc_2', '2027-01-07', '2027-02-05', 9900, null);
  `);
});
after(() => db.close());

const one = async (sql) => (await db.query(sql)).rows[0];

test('lots and packs are spin, an order is sold by tockica, classes start on 7 January', async () => {
  assert.equal((await one('select room from lots')).room, 'spin');
  assert.equal((await one('select room from packs')).room, 'spin');
  assert.equal((await one('select seller from orders')).seller, 'tockica');
  assert.equal((await one(`select to_char(first_class_on, 'YYYY-MM-DD') as d from settings`)).d, '2027-01-07');
});

test('only spin and pilates are rooms, and only tockica sells', async () => {
  await assert.rejects(db.exec(`update lots set room = 'yoga'`), /check constraint/i);
  await assert.rejects(db.exec(`update packs set room = 'yoga'`), /check constraint/i);
  await assert.rejects(db.exec(`update orders set seller = 'someone'`), /check constraint/i);
});

test('the Multisport columns are gone', async () => {
  const left = (await db.query(`select column_name from information_schema.columns where table_schema = current_schema() and column_name like '%multisport%'`)).rows;
  assert.deepEqual(left, []);
});

test('the rules get the account\'s paid passes with plain dates, and the first class day', async () => {
  const { passes, firstClassOn } = await runInStore(db, { accountId: 'acc_1' }, (s) => ({ passes: s.passes, firstClassOn: s.settings.firstClassOn }));
  assert.deepEqual(passes.map((p) => [p.id, p.accountId, p.validFrom, p.validTo]), [['pass_paid', 'acc_1', '2027-01-07', '2027-02-05']]);
  assert.equal(firstClassOn, '2027-01-07');
  assert.deepEqual(await runInStore(db, { accountId: 'acc_2' }, (s) => s.passes), []);
});

test('passes are read only for the rules', async () => {
  await assert.rejects(runInStore(db, { accountId: 'acc_1' }, (s) => { s.passes.pop(); }), /passes is read only/);
});
