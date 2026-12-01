// scripts/packs.js loads the price list into the packs table. The pack lengths come from the owner, so a list with a
// gap must write nothing at all.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openTestDb } from './db.js';
import { upsertPacks } from '../scripts/packs.js';

let db;
before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
});
after(() => db.close());
beforeEach(() => db.exec('delete from packs'));

const rows = async () => (await db.query('select id, name, price_cents, classes, valid_days, intro, active, room from packs order by id')).rows;
const five = { id: 'regular-5', name: '5 dolazaka', priceCents: 6500, classes: 5, validDays: 45, intro: false };
const intro = { id: 'intro-1', name: 'Prvi put, 1 dolazak', priceCents: 1000, classes: 1, validDays: 30, intro: true };

test('upsertPacks inserts then updates by id, and never deletes', async () => {
  assert.equal(await upsertPacks(db, [five, intro]), 2);
  await db.exec('update packs set active = false');
  assert.equal(await upsertPacks(db, [{ ...five, name: 'Pet', priceCents: 7000, validDays: 60 }]), 1);
  assert.deepEqual(await rows(), [
    { id: 'intro-1', name: 'Prvi put, 1 dolazak', price_cents: 1000, classes: 1, valid_days: 30, intro: true, active: false, room: 'spin' },
    { id: 'regular-5', name: 'Pet', price_cents: 7000, classes: 5, valid_days: 60, intro: false, active: true, room: 'spin' },
  ]);
});

test('a pack without validDays or a price writes nothing', async () => {
  for (const gap of [{ validDays: null }, { priceCents: undefined }]) {
    await assert.rejects(upsertPacks(db, [five, { ...intro, ...gap }]), /intro-1/);
    assert.deepEqual(await rows(), []);
  }
});

// The file stays unfinished until the owner gives each pack's length; its prices must already match the site's.
test('packs.json has the site\'s pack ids and prices', () => {
  const site = readFileSync(new URL('../../site/src/data/packs.ts', import.meta.url), 'utf8');
  const wanted = [...site.matchAll(/id: '([\w-]+)', classes: (\d+), priceEur: (\d+), (?:intro: (true))?/g)]
    .map(([, id, classes, eur, isIntro]) => [id, Number(classes), Number(eur) * 100, Boolean(isIntro)]);
  assert.equal(wanted.length, 7);
  const file = JSON.parse(readFileSync(new URL('../scripts/packs.json', import.meta.url), 'utf8'));
  assert.deepEqual(file.map((p) => [p.id, p.classes, p.priceCents, p.intro]), wanted);
});
