// The owner adds credits and grants the Waitlist offer pass by hand, for people who pay by bank transfer (ADR 0004,
// update 2026-12-01). One factor, so every grant is logged with who did it and why. Real router, PGlite.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openTestDb } from './db.js';
import { createRoute } from '../server/index.js';
import { createStaffSession } from '../server/staff-session.js';
import { createSession } from '../server/session.js';
import { signUp } from '../server/signup.js';

let db, clock;
const now = () => clock;
const T0 = '2026-12-22T10:00:00Z';
const BASE = '/api/osoblje/krediti';

before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
});
after(() => db.close());
beforeEach(async () => {
  clock = new Date(T0);
  await db.exec(`
    delete from staff_log; delete from staff_sessions; delete from sessions; delete from staff;
    delete from legacy_packs; delete from lots; delete from passes; delete from accounts;
    insert into staff (id, supabase_user_id, name, email, role) values
      ('st_own', 'sb_o', 'Dunia', 'owner@studio.test', 'owner'),
      ('st_rec', 'sb_r', 'Desk', 'desk@studio.test', 'reception'),
      ('st_ins', 'sb_i', 'Trainer', 'trainer@studio.test', 'instructor');
    insert into accounts (id, name, email) values ('acc_1', 'Ana Anic', 'ana@example.test');
  `);
});

const call = async (path, { body, cookie } = {}) =>
  createRoute({ pool: () => db, auth: null, now })(new Request(`https://app.example.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }));
const as = async (staffId) => {
  const cookie = (await createStaffSession(db, staffId, clock)).cookie.split(';')[0];
  return {
    find: (email) => call(`${BASE}?email=${encodeURIComponent(email)}`, { cookie }),
    add: (body) => call(`${BASE}/dodaj`, { body, cookie }),
    pass: (body) => call(`${BASE}/propusnica`, { body, cookie }),
    log: () => call(`${BASE}/zapisnik`, { cookie }),
  };
};
const count = async (t) => (await db.query(`select count(*)::int n from ${t}`)).rows[0].n;
const written = async () => [await count('lots'), await count('legacy_packs'), await count('passes'), await count('staff_log')];
const grant = { email: 'ana@example.test', classes: 5, expiresOn: '2027-03-31', reason: 'Uplata na račun 21.12.' };

test('reception, a trainer, a rider and a visitor are refused on every krediti route', async () => {
  const rider = (await createSession(db, 'acc_1', clock)).cookie.split(';')[0];
  for (const [path, body] of [[`${BASE}?email=ana@example.test`], [`${BASE}/dodaj`, grant], [`${BASE}/propusnica`, grant], [`${BASE}/zapisnik`]]) {
    for (const staffId of ['st_rec', 'st_ins']) {
      const cookie = (await createStaffSession(db, staffId, clock)).cookie.split(';')[0];
      assert.equal((await call(path, { body, cookie })).status, 403, `${staffId} ${path}`);
    }
    assert.equal((await call(path, { body, cookie: rider })).status, 401, `rider ${path}`);
    assert.equal((await call(path, { body })).status, 401, `visitor ${path}`);
  }
  assert.deepEqual(await written(), [0, 0, 0, 0]);
});

test('the owner adds 5 credits to an account and the balance shows 5', async () => {
  const owner = await as('st_own');
  const res = await owner.add({ ...grant, email: ' Ana@Example.test ' });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true, waiting: false });
  assert.deepEqual(await (await owner.find('ANA@example.test')).json(), {
    account: { name: 'Ana Anic', email: 'ana@example.test' }, credits: 5, pass: null, waiting: [],
  });
});

test('credits for an email with no account wait, and become a lot at signup', async () => {
  const owner = await as('st_own');
  assert.deepEqual(await (await owner.add({ ...grant, email: 'novi@example.test', classes: 3 })).json(), { ok: true, waiting: true });
  assert.deepEqual(await (await owner.find('novi@example.test')).json(), {
    account: null, credits: 0, pass: null, waiting: [{ classes: 3, expiresOn: '2027-03-31' }],
  });
  await signUp(db, { firstName: 'Novi', lastName: 'Klijent', email: 'Novi@example.test', birthDate: '1990-05-17', acceptedTerms: true }, clock);
  const found = await (await owner.find('novi@example.test')).json();
  assert.deepEqual([found.credits, found.waiting], [3, []]);
});

test('the owner grants the offer pass once, a second time is 409', async () => {
  const owner = await as('st_own');
  assert.equal((await owner.pass({ email: 'ana@example.test', reason: 'Uplata 99 EUR' })).status, 201);
  const p = (await db.query(`select kind, to_char(valid_from, 'YYYY-MM-DD') f, to_char(valid_to, 'YYYY-MM-DD') t, to_char(paid_on, 'YYYY-MM-DD') paid, price_cents, order_id, note from passes`)).rows;
  assert.deepEqual(p, [{ kind: 'waitlist_offer', f: '2027-01-07', t: '2027-02-05', paid: '2026-12-22', price_cents: 9900, order_id: null, note: 'Uplata 99 EUR' }]);
  assert.deepEqual((await (await owner.find('ana@example.test')).json()).pass, { validFrom: '2027-01-07', validTo: '2027-02-05' });
  const again = await owner.pass({ email: 'ana@example.test', reason: 'opet' });
  assert.deepEqual([again.status, (await again.json()).code], [409, 'already_has_pass']);
  assert.deepEqual(await written(), [0, 0, 1, 1]);
});

test('a pass for an email with no account is 404 and writes nothing', async () => {
  const res = await (await as('st_own')).pass({ email: 'novi@example.test', reason: 'uplata' });
  assert.deepEqual([res.status, (await res.json()).code], [404, 'no_account']);
  assert.deepEqual(await written(), [0, 0, 0, 0]);
});

test('every grant writes one log row with the owner and the reason, newest first', async () => {
  const owner = await as('st_own');
  await owner.add(grant);
  clock = new Date('2026-12-22T11:00:00Z');
  await owner.add({ ...grant, email: 'novi@example.test', classes: 1, reason: 'Gotovina' });
  clock = new Date('2026-12-22T12:00:00Z');
  await owner.pass({ email: 'ana@example.test', reason: 'Uplata 99 EUR' });
  const rows = (await db.query('select type, account_id, staff_id from staff_log order by at')).rows;
  assert.deepEqual(rows, [
    { type: 'credit_add', account_id: 'acc_1', staff_id: 'st_own' },
    { type: 'credit_add', account_id: null, staff_id: 'st_own' },
    { type: 'pass_grant', account_id: 'acc_1', staff_id: 'st_own' },
  ]);
  await db.exec(`insert into staff_log (type, detail, staff_id) values ('check_in', 'booked to attended', 'st_rec')`);
  assert.deepEqual((await (await owner.log()).json()).entries, [
    { type: 'pass_grant', at: '2026-12-22T12:00:00.000Z', staff: 'Dunia', email: 'ana@example.test', reason: 'Uplata 99 EUR', validFrom: '2027-01-07', validTo: '2027-02-05' },
    { type: 'credit_add', at: '2026-12-22T11:00:00.000Z', staff: 'Dunia', email: 'novi@example.test', reason: 'Gotovina', classes: 1, expiresOn: '2027-03-31' },
    { type: 'credit_add', at: '2026-12-22T10:00:00.000Z', staff: 'Dunia', email: 'ana@example.test', reason: grant.reason, classes: 5, expiresOn: '2027-03-31' },
  ]);
});

test('a missing or bad field is 400 with its own code and writes nothing', async () => {
  const owner = await as('st_own');
  for (const [change, code] of [
    [{ reason: undefined }, 'bad_reason'], [{ reason: '   ' }, 'bad_reason'], [{ reason: 'x'.repeat(201) }, 'bad_reason'],
    [{ email: 'ana' }, 'bad_email'], [{ email: 7 }, 'bad_email'],
    [{ classes: 0 }, 'bad_classes'], [{ classes: 51 }, 'bad_classes'], [{ classes: 2.5 }, 'bad_classes'], [{ classes: '5' }, 'bad_classes'],
    [{ expiresOn: '2026-12-21' }, 'bad_date'], [{ expiresOn: '2027-02-30' }, 'bad_date'], [{ expiresOn: '31.03.2027' }, 'bad_date'],
  ]) {
    const res = await owner.add({ ...grant, ...change });
    assert.deepEqual([res.status, (await res.json()).code], [400, code], JSON.stringify(change));
  }
  assert.equal((await owner.pass({ email: 'ana@example.test' })).status, 400);
  assert.equal((await owner.add('not json')).status, 400);
  assert.deepEqual(await written(), [0, 0, 0, 0]);
});

test('credits may expire today, and a GET cannot grant', async () => {
  const owner = await as('st_own');
  assert.equal((await owner.add({ ...grant, expiresOn: '2026-12-22' })).status, 201);
  const cookie = (await createStaffSession(db, 'st_own', clock)).cookie.split(';')[0];
  assert.equal((await call(`${BASE}/dodaj`, { cookie })).status, 405);
  assert.equal((await call(`${BASE}/propusnica`, { cookie })).status, 405);
});

// If the log cannot be written, the grant must not stay: an unlogged grant is the thing the log exists to stop.
test('a grant whose log row fails is not kept', async (t) => {
  t.mock.method(console, 'error', () => {});
  const owner = await as('st_own');
  await db.exec(`alter table staff_log add constraint no_grants check (type <> 'credit_add' and type <> 'pass_grant') not valid`);
  try {
    assert.equal((await owner.add(grant)).status, 500);
    assert.equal((await owner.pass({ email: 'ana@example.test', reason: 'r' })).status, 500);
    assert.deepEqual(await written(), [0, 0, 0, 0]);
  } finally {
    await db.exec('alter table staff_log drop constraint no_grants');
  }
});
