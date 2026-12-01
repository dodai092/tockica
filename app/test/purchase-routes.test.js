// Buying by card (ADR 0010): the order routes, the Stripe webhook and the sweep that expires unpaid orders. Real router,
// PGlite, a fake Stripe for Checkout, and webhook bodies signed here.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { openTestDb } from './db.js';
import { createRoute } from '../server/index.js';
import { createSession } from '../server/session.js';
import { createStaffSession } from '../server/staff-session.js';

let db, clock, stripe;
const now = () => clock;
const T0 = '2026-12-22T10:00:00Z';
const SITE = 'https://studio.example.test';
const SECRET = 'whsec_test';
const ENV = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET };

before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
});
after(() => db.close());

beforeEach(async () => {
  clock = new Date(T0);
  stripe = { sent: [], closed: [], down: false, keepsOpen: false };
  await db.exec(`
    delete from passes; truncate payment_events; delete from payments; delete from orders; delete from sessions;
    delete from staff_sessions; delete from staff; delete from lots; delete from accounts; delete from packs;
    update settings set max_passes = null, credits_enabled = false;
    insert into accounts (id, first_name, last_name, name, email, waitlist_joined_at) values
      ('acc_1', 'Ana', 'Anic', 'Ana Anic', 'ana@example.test', '2026-12-01T10:00:00Z');
    insert into packs (id, name, price_cents, classes, valid_days, intro) values
      ('regular-5', '5 dolazaka', 6500, 5, 45, false),
      ('intro-1', 'Prvi put, 1 dolazak', 1000, 1, 30, true),
      ('intro-3', 'Prvi put, 3 dolaska', 3000, 3, 30, true);
  `);
});

const fetchFn = async (url, init) => {
  const closing = /\/checkout\/sessions\/(.+)\/expire$/.exec(url);
  if (closing) {
    // Stripe closes only a page that is still open. A paid one is refused.
    if (stripe.keepsOpen) return Response.json({ error: { message: 'not open' } }, { status: 400 });
    stripe.closed.push(closing[1]);
    return Response.json({ id: closing[1], status: 'expired' });
  }
  stripe.sent.push({ url, form: Object.fromEntries(new URLSearchParams(String(init.body))) });
  if (stripe.down) return Response.json({ error: { message: 'down' } }, { status: 500 });
  return Response.json({ id: `cs_${stripe.sent.length}`, url: `https://checkout.stripe.test/cs_${stripe.sent.length}` });
};
const app = (env = ENV) => createRoute({ pool: () => db, auth: null, now, siteUrl: SITE, env, fetchFn });
const request = (path, { method = 'GET', body, headers = {} } = {}, env) =>
  app(env)(new Request(`https://app.example.test${path}`, { method, headers, body }));
const rider = async (accountId = 'acc_1') => {
  const cookie = (await createSession(db, accountId, clock)).cookie.split(';')[0];
  return {
    buy: (body, env) => request('/api/orders', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { cookie } }, env),
    shop: (env) => request('/api/orders', { headers: { cookie } }, env),
    status: (id) => request(`/api/orders/status?id=${id}`, { headers: { cookie } }),
    me: async () => (await request('/api/me', { headers: { cookie } })).json(),
  };
};
const orders = async () => (await db.query('select id, product_kind, pack_id, amount_cents, status, seller from orders order by created_at, id')).rows;
const count = async (t) => (await db.query(`select count(*)::int n from ${t}`)).rows[0].n;
const codeOf = async (res) => [res.status, (await res.json()).code];

/** What Stripe sends once the buyer has paid for the order. */
const webhook = (order, { amount = order.amount_cents, ref = 'pi_1', type = 'checkout.session.completed', secret = SECRET, env } = {}) => {
  const body = JSON.stringify({ type, data: { object: { id: 'cs_1', client_reference_id: order.id, amount_total: amount, payment_intent: ref, payment_status: 'paid' } } });
  const t = Math.floor(clock.getTime() / 1000);
  const signature = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  return request('/api/stripe/webhook', { method: 'POST', body, headers: { 'stripe-signature': signature } }, env);
};

test('a customer starts a pack order and gets the Stripe url', async () => {
  const res = await (await rider()).buy({ kind: 'pack', packId: 'regular-5', amountCents: 1 });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { url: 'https://checkout.stripe.test/cs_1' });
  const [o] = await orders();
  assert.deepEqual([o.product_kind, o.pack_id, o.amount_cents, o.status, o.seller], ['pack', 'regular-5', 6500, 'pending', 'tockica']);
  const { form } = stripe.sent[0];
  assert.deepEqual(
    [form['line_items[0][price_data][unit_amount]'], form['line_items[0][price_data][product_data][name]'], form.client_reference_id, form.success_url, form.cancel_url],
    ['6500', '5 dolazaka', o.id, `${SITE}/moj-racun?narudzba=${o.id}`, `${SITE}/moj-racun`]
  );
});

test('the offer is named for the buyer on the payment page', async () => {
  assert.equal((await (await rider()).buy({ kind: 'waitlist_offer' })).status, 201);
  const { form } = stripe.sent[0];
  assert.deepEqual([form['line_items[0][price_data][product_data][name]'], form['line_items[0][price_data][unit_amount]']], ['Waitlist ponuda', '9900']);
});

test('a staff session and a visitor cannot order, and only GET and POST are taken', async () => {
  await db.exec("insert into staff (id, supabase_user_id, name, email, role) values ('st_1', 'sb_1', 'Dunia', 'owner@studio.test', 'owner')");
  const staff = (await createStaffSession(db, 'st_1', clock)).cookie.split(';')[0];
  const body = JSON.stringify({ kind: 'pack', packId: 'regular-5' });
  assert.equal((await request('/api/orders', { method: 'POST', body, headers: { cookie: staff } })).status, 401);
  assert.equal((await request('/api/orders', { method: 'POST', body })).status, 401);
  const cookie = (await createSession(db, 'acc_1', clock)).cookie.split(';')[0];
  assert.equal((await request('/api/orders', { method: 'PUT', body, headers: { cookie } })).status, 405);
  assert.equal((await request('/api/orders')).status, 401);
  assert.deepEqual([await count('orders'), stripe.sent.length], [0, 0]);
});

test('a refusal is 409 with its code, before Stripe is called', async () => {
  const ana = await rider();
  for (const body of ['not json', {}, { kind: 'pack' }, { kind: 'pack', packId: 'nope' }, { kind: 'pack', packId: { id: 'regular-5' } }]) {
    assert.deepEqual(await codeOf(await ana.buy(body)), [409, 'unknown_pack'], JSON.stringify(body));
  }
  clock = new Date('2027-01-02T10:00:00Z');
  assert.deepEqual(await codeOf(await (await rider()).buy({ kind: 'waitlist_offer' })), [409, 'sale_closed']);
  assert.deepEqual([await count('orders'), stripe.sent.length], [0, 0]);
});

test('the webhook grants the pack once, and the status route says paid to its owner only', async () => {
  const ana = await rider();
  await ana.buy({ kind: 'pack', packId: 'regular-5' });
  const [o] = await orders();
  assert.deepEqual(await (await ana.status(o.id)).json(), { id: o.id, status: 'pending', product_kind: 'pack', amount_cents: 6500 });
  assert.equal((await webhook(o)).status, 200);
  assert.equal((await webhook(o)).status, 200);
  assert.equal((await webhook(o, { type: 'payment_intent.created' })).status, 200);
  assert.equal((await (await ana.status(o.id)).json()).status, 'paid');
  const lots = (await db.query('select pack_id, remaining, origin from lots')).rows;
  assert.deepEqual(lots, [{ pack_id: 'regular-5', remaining: 5, origin: 'purchase' }]);

  await db.exec("insert into accounts (id, name, email) values ('acc_2', 'B', 'b@example.test')");
  assert.equal((await (await rider('acc_2')).status(o.id)).status, 404);
  assert.equal((await ana.status('or_missing')).status, 404);
  assert.equal((await ana.status('')).status, 404);
});

test('a webhook with a bad signature is 400 and grants nothing', async () => {
  await (await rider()).buy({ kind: 'pack', packId: 'regular-5' });
  const [o] = await orders();
  assert.equal((await webhook(o, { secret: 'whsec_wrong' })).status, 400);
  assert.equal((await request('/api/stripe/webhook', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await request('/api/stripe/webhook')).status, 405);
  assert.equal(await count('payment_events'), 0);
  assert.deepEqual([await count('lots'), await count('payments'), (await orders())[0].status], [0, 0, 'pending']);
});

test('money that cannot be granted is answered 200, so Stripe stops, and logged with the order', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...a) => logged.push(a.join(' ')));
  await (await rider()).buy({ kind: 'pack', packId: 'regular-5' });
  const [o] = await orders();
  assert.equal((await webhook(o, { amount: 100 })).status, 200);
  assert.deepEqual([await count('lots'), await count('payments'), (await orders())[0].status], [0, 0, 'pending']);
  assert.equal((await webhook(o, { ref: 'pi_a' })).status, 200);
  assert.equal((await webhook(o, { ref: 'pi_b' })).status, 200);
  assert.equal(await count('lots'), 1);
  assert.equal(logged.length, 2);
  assert.match(logged[0], new RegExp(`amount_mismatch.*${o.id}.*pi_1`));
  assert.match(logged[1], new RegExp(`double_payment.*${o.id}.*pi_b`));
});

// A Payment Link or a checkout made in Stripe's dashboard. An error answer would make Stripe retry and in time switch
// the endpoint off, and then no card buyer would get anything.
test('a signed payment that no order here explains is answered 200, stored and logged', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...a) => logged.push(a.join(' ')));
  for (const [id, ref] of [[null, 'pi_link'], ['someone-elses-reference', 'pi_other']]) {
    assert.equal((await webhook({ id, amount_cents: 500 }, { ref })).status, 200, String(id));
  }
  assert.deepEqual([await count('payment_events'), await count('payments'), await count('lots'), await count('passes')], [2, 0, 0, 0]);
  assert.equal(logged.length, 2);
  assert.match(logged[0], /no order.*pi_link/i);
});

test('a grant that fails is not answered 200, so Stripe sends it again', async (t) => {
  t.mock.method(console, 'error', () => {});
  await (await rider()).buy({ kind: 'pack', packId: 'regular-5' });
  const [o] = await orders();
  await db.exec(`alter table lots add constraint no_buy check (origin <> 'purchase') not valid`);
  try {
    assert.equal((await webhook(o)).status, 500);
    assert.deepEqual([await count('payments'), (await orders())[0].status], [0, 'pending']);
  } finally {
    await db.exec('alter table lots drop constraint no_buy');
  }
  assert.equal((await webhook(o)).status, 200);
  assert.equal(await count('lots'), 1);
});

test('without the Stripe keys, ordering and the webhook are 503 and write nothing', async () => {
  const ana = await rider();
  for (const env of [{}, { STRIPE_SECRET_KEY: 'sk_test_x' }, { STRIPE_WEBHOOK_SECRET: SECRET }]) {
    assert.equal((await ana.buy({ kind: 'pack', packId: 'regular-5' }, env)).status, 503, JSON.stringify(env));
  }
  assert.equal((await webhook({ id: 'or_1', amount_cents: 1 }, { env: {} })).status, 503);
  assert.deepEqual([await count('orders'), await count('payment_events'), stripe.sent.length], [0, 0, 0]);
});

test('when Stripe fails the order is closed, so the buyer can try again at once', async (t) => {
  t.mock.method(console, 'error', () => {});
  const ana = await rider();
  stripe.down = true;
  assert.deepEqual(await codeOf(await ana.buy({ kind: 'waitlist_offer' })), [409, 'provider_unavailable']);
  assert.deepEqual((await orders()).map((o) => o.status), ['failed']);
  stripe.down = false;
  assert.equal((await ana.buy({ kind: 'waitlist_offer' })).status, 201);
});

test('each intro pack can be bought once, and both are separate', async () => {
  const ana = await rider();
  assert.equal((await ana.buy({ kind: 'pack', packId: 'intro-1' })).status, 201);
  assert.equal((await webhook((await orders())[0])).status, 200);
  assert.deepEqual(await codeOf(await ana.buy({ kind: 'pack', packId: 'intro-1' })), [409, 'intro_used']);
  assert.equal((await ana.buy({ kind: 'pack', packId: 'intro-3' })).status, 201);
});

// Leaving Stripe's page without paying must not lock the buyer out. The old page is closed first, so only one can be paid.
for (const [what, body] of [['the offer', { kind: 'waitlist_offer' }], ['an intro pack', { kind: 'pack', packId: 'intro-1' }]]) {
  test(`${what}: buying again closes the old Stripe page and opens a new one`, async () => {
    const ana = await rider();
    assert.equal((await ana.buy(body)).status, 201);
    const again = await ana.buy(body);
    assert.deepEqual([again.status, await again.json()], [201, { url: 'https://checkout.stripe.test/cs_2' }]);
    assert.deepEqual(stripe.closed, ['cs_1']);
    assert.deepEqual((await orders()).map((o) => o.status).sort(), ['failed', 'pending']);
  });
}

for (const [what, body, why] of [
  ['the offer', { kind: 'waitlist_offer' }, 'already_ordered'],
  ['an intro pack', { kind: 'pack', packId: 'intro-1' }, 'intro_used'],
]) {
  test(`${what}: when Stripe will not close the old page, there is no second order`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const ana = await rider();
    await ana.buy(body);
    stripe.keepsOpen = true;
    assert.deepEqual(await codeOf(await ana.buy(body)), [409, why]);
    assert.deepEqual([(await orders()).map((o) => o.status), stripe.sent.length], [['pending'], 1]);
  });
}

test("the Stripe page outlives the order by a minute, and in that minute it is closed too", async (t) => {
  t.mock.method(console, 'error', () => {});
  await (await rider()).buy({ kind: 'pack', packId: 'intro-1' });
  clock = new Date('2026-12-22T10:30:30Z');
  stripe.keepsOpen = true;
  assert.deepEqual(await codeOf(await (await rider()).buy({ kind: 'pack', packId: 'intro-1' })), [409, 'intro_used']);
  stripe.keepsOpen = false;
  assert.equal((await (await rider()).buy({ kind: 'pack', packId: 'intro-1' })).status, 201);
  assert.deepEqual(stripe.closed, ['cs_1']);
});

test("only this account's page for the same thing is closed", async () => {
  await db.exec("insert into accounts (id, name, email, waitlist_joined_at) values ('acc_2', 'B', 'b@example.test', '2026-12-01T10:00:00Z')");
  const ana = await rider();
  await ana.buy({ kind: 'pack', packId: 'intro-1' });
  await (await rider('acc_2')).buy({ kind: 'pack', packId: 'intro-1' });
  await ana.buy({ kind: 'pack', packId: 'intro-3' });
  await ana.buy({ kind: 'waitlist_offer' });
  await ana.buy({ kind: 'pack', packId: 'regular-5' });
  await ana.buy({ kind: 'pack', packId: 'regular-5' });
  assert.deepEqual([stripe.closed, stripe.sent.length], [[], 6]);
});

test('an intro pack left unpaid on Stripe stays on the list, so it can be bought again', async () => {
  const ana = await rider();
  await ana.buy({ kind: 'pack', packId: 'intro-1' });
  assert.deepEqual((await forSale(ana)).packs.map((p) => p.id), ['intro-1', 'intro-3', 'regular-5']);
});

test('an unpaid intro order stops counting once its time is up', async () => {
  await (await rider()).buy({ kind: 'pack', packId: 'intro-1' });
  clock = new Date('2026-12-22T10:31:00Z');
  assert.equal((await (await rider()).buy({ kind: 'pack', packId: 'intro-1' })).status, 201);
  assert.deepEqual(stripe.closed, [], 'the old page is gone by itself');
  assert.deepEqual((await orders()).map((o) => o.status), ['expired', 'pending']);
});

test('an intro pack after a regular pack is 409 intro_used, by order or by a lot', async () => {
  const ana = await rider();
  await ana.buy({ kind: 'pack', packId: 'regular-5' });
  assert.equal((await ana.buy({ kind: 'pack', packId: 'intro-1' })).status, 201, 'an unpaid regular order is not a purchase');
  await db.exec("delete from orders; insert into lots (id, account_id, pack_id, expires_at, remaining, origin) values ('lot_1', 'acc_1', 'regular-5', '2027-03-01T00:00:00Z', 0, 'purchase')");
  assert.deepEqual(await codeOf(await ana.buy({ kind: 'pack', packId: 'intro-3' })), [409, 'intro_used']);
  assert.equal((await ana.buy({ kind: 'pack', packId: 'regular-5' })).status, 201);
});

test('the offer for an account with a hand-granted pass is 409 already_has_pass', async () => {
  await db.exec("insert into passes (id, account_id, valid_from, valid_to, price_cents, paid_on) values ('ps_1', 'acc_1', '2027-01-07', '2027-02-05', 9900, '2026-12-21')");
  assert.deepEqual(await codeOf(await (await rider()).buy({ kind: 'waitlist_offer' })), [409, 'already_has_pass']);
  assert.equal(await count('orders'), 0);
});

test('/api/me shows a pass bought for 7 January already in December, and not an unpaid one', async () => {
  const ana = await rider();
  await db.exec("insert into passes (id, account_id, valid_from, valid_to, price_cents, paid_on) values ('ps_1', 'acc_1', '2027-01-07', '2027-02-05', 9900, null)");
  assert.equal((await ana.me()).pass, null);
  await db.exec("update passes set paid_on = '2026-12-20'; update settings set credits_enabled = true");
  const me = await ana.me();
  assert.deepEqual([me.pass, me.credits], [{ validFrom: '2027-01-07', validTo: '2027-02-05' }, 0]);
});

const OFFER_NOW = { priceCents: 9900, validFrom: '2027-01-07', validTo: '2027-02-05', saleTo: '2026-12-31' };
const forSale = async (who) => (await (await who.shop()).json());

test('an account sees what it can buy: the offer and the active packs with how long they last', async () => {
  await db.exec(`insert into packs (id, name, price_cents, classes, valid_days, active) values ('old', 'Old', 100, 1, 30, false)`);
  assert.deepEqual(await forSale(await rider()), {
    offer: OFFER_NOW,
    packs: [{ id: 'intro-1', validDays: 30 }, { id: 'intro-3', validDays: 30 }, { id: 'regular-5', validDays: 45 }],
  });
});

test('the offer is shown only to an account that can buy it today', async () => {
  const offer = async () => (await forSale(await rider())).offer;
  await db.exec("update accounts set waitlist_joined_at = null");
  assert.equal(await offer(), null, 'never joined the waitlist');
  await db.exec("update accounts set waitlist_joined_at = '2027-01-02T10:00:00Z'");
  assert.equal(await offer(), null, 'joined too late');
  await db.exec("update accounts set waitlist_joined_at = '2026-12-01T10:00:00Z'");
  clock = new Date('2026-12-31T22:30:00Z');
  assert.deepEqual(await offer(), OFFER_NOW, '23:30 on 31 December in Zagreb');
  clock = new Date('2026-12-31T23:30:00Z');
  assert.equal(await offer(), null, 'after the sale');
  clock = new Date(T0);
  await db.exec(`update settings set max_passes = 1;
    insert into accounts (id, name, email) values ('acc_2', 'B', 'b@example.test');
    insert into passes (id, account_id, valid_from, valid_to, price_cents, paid_on) values ('ps_2', 'acc_2', '2027-01-07', '2027-02-05', 9900, '2026-12-21')`);
  assert.equal(await offer(), null, 'sold out');
  await db.exec('update settings set max_passes = null');
  await db.exec('update passes set account_id = \'acc_1\'');
  assert.equal(await offer(), null, 'already has it');
});

test('intro packs leave the list once used, all of them after a regular pack', async () => {
  const ids = async () => (await forSale(await rider())).packs.map((p) => p.id);
  await db.exec("insert into lots (id, account_id, pack_id, expires_at, remaining, origin) values ('lot_1', 'acc_1', 'intro-1', '2027-03-01T00:00:00Z', 1, 'purchase')");
  assert.deepEqual(await ids(), ['intro-3', 'regular-5']);
  await db.exec("update lots set pack_id = 'regular-5'");
  assert.deepEqual(await ids(), ['regular-5']);
});

test('with no Stripe keys there is nothing to buy', async () => {
  assert.equal((await (await rider()).shop({})).status, 503);
});

test('an English buyer comes back to the English page, and no other address can be asked for', async () => {
  const ana = await rider();
  await ana.buy({ kind: 'pack', packId: 'regular-5', lang: 'en' });
  await ana.buy({ kind: 'pack', packId: 'regular-5', lang: 'https://elsewhere.test' });
  assert.deepEqual(stripe.sent.map((s) => [s.form.success_url.replace(/=or_.*/, '='), s.form.cancel_url]), [
    [`${SITE}/en/my-account?narudzba=`, `${SITE}/en/my-account`],
    [`${SITE}/moj-racun?narudzba=`, `${SITE}/moj-racun`],
  ]);
});

test('orders are expired every 15 minutes, and without a database nothing happens', async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const fn = await import('../server/functions/expire-orders.js');
    assert.equal(fn.config.schedule, '*/15 * * * *');
    assert.equal((await fn.default()).status, 503);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
