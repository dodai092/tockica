// Buying on Moj račun (preview A, 2026-12-01): what is offered, what the balance card says, and what is said after
// coming back from Stripe. The app decides who may buy what. Needs a build (dist/) for the last two tests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  balanceView,
  buyList,
  offerDays,
  orderIdFrom,
  orderNotice,
  packName,
  readOrder,
  readShop,
  shortDay,
  startPurchase,
} from '../src/lib/purchase.ts';
import { packs, regularPacks } from '../src/data/packs.ts';
import { getCopy, pathFor } from '../src/i18n/index.ts';

const reply =
  (status, body = {}) =>
  async () => ({ status, json: async () => body });
const down = async () => {
  throw new TypeError('network');
};
const OFFER = { priceCents: 9900, validFrom: '2027-01-07', validTo: '2027-02-05', saleTo: '2026-12-31' };

test('the shop is what the app says it is, and nothing when it cannot be read', async () => {
  const shop = { offer: OFFER, packs: [{ id: 'regular-5', validDays: 40 }] };
  const calls = [];
  assert.deepEqual(
    await readShop(async (url, init) => (calls.push([url, init.credentials]), reply(200, shop)())),
    shop
  );
  assert.deepEqual(calls, [['/api/orders', 'same-origin']]);
  for (const send of [reply(503), reply(401), reply(200, {}), reply(200, { offer: null }), down])
    assert.equal(await readShop(send), null);
});

test('the offer is on screen only when the app says this account can buy it', async () => {
  assert.equal((await readShop(reply(200, { offer: null, packs: [] }))).offer, null);
});

test('the packs and prices come from the site price list, narrowed to what the account can buy', () => {
  const shop = {
    offer: null,
    packs: [
      { id: 'regular-5', validDays: 40 },
      { id: 'intro-3', validDays: 30 },
      { id: 'not-on-the-site', validDays: 30 },
    ],
  };
  assert.deepEqual(buyList(shop), {
    intro: [{ id: 'intro-3', classes: 3, priceEur: 30, discountPct: null, validDays: 30 }],
    regular: [{ id: 'regular-5', classes: 5, priceEur: 65, discountPct: 13, validDays: 40 }],
  });
  const all = { offer: null, packs: [...packs, ...regularPacks].map((p) => ({ id: p.id, validDays: 30 })) };
  const list = buyList(all);
  assert.deepEqual(
    [...list.intro, ...list.regular].map((p) => [p.id, p.priceEur]),
    [...packs, ...regularPacks].map((p) => [p.id, p.priceEur])
  );
});

test('pack names count in each language', () => {
  const words = (lang) => getCopy(lang).accountPage.buy;
  assert.deepEqual(
    [1, 3, 5, 9, 12, 21].map((n) => packName(n, words('hr'))),
    ['1 dolazak', '3 dolaska', '5 dolazaka', '9 dolazaka', '12 dolazaka', '21 dolazak']
  );
  assert.deepEqual(
    [1, 3, 12].map((n) => packName(n, words('en'))),
    ['1 class', '3 classes', '12 classes']
  );
});

test('the offer length counts both end days, and short dates read like the studio writes them', () => {
  assert.equal(offerDays(OFFER), 30);
  assert.equal(shortDay('2027-01-07', 'hr-HR'), '7.1.');
  assert.equal(shortDay('2027-02-05', 'en-GB'), '5 Feb');
});

test('a pass bought for later is shown with its dates, with any credits beside it', () => {
  const pass = { validFrom: '2027-01-07', validTo: '2027-02-05' };
  assert.deepEqual(balanceView({ credits: 0, pass }, '2026-12-20'), { kind: 'pass', ...pass, extra: 0 });
  assert.deepEqual(balanceView({ credits: 3, pass }, '2026-12-20'), { kind: 'pass', ...pass, extra: 3 });
  assert.deepEqual(balanceView({ credits: 'unlimited', pass }, '2027-02-05'), { kind: 'pass', ...pass, extra: 0 });
  assert.deepEqual(balanceView({ pass }, '2026-12-20'), { kind: 'pass', ...pass, extra: 0 });
});

test('without a pass, or after it, the balance is the credits, and nothing while credits are off', () => {
  const pass = { validFrom: '2027-01-07', validTo: '2027-02-05' };
  assert.deepEqual(balanceView({ credits: 4, pass: null }, '2026-12-20'), { kind: 'credits', n: 4 });
  assert.deepEqual(balanceView({ credits: 0, pass }, '2027-02-06'), { kind: 'credits', n: 0 });
  assert.equal(balanceView({}, '2026-12-20'), null);
  assert.equal(balanceView({ pass }, '2027-02-06'), null);
});

test('buying sends the product and language, and goes only to an https address the app gave', async () => {
  const sent = [];
  const go = async (url, init) => (
    sent.push([url, JSON.parse(init.body)]),
    reply(201, { url: 'https://checkout.stripe.com/c/pay' })()
  );
  assert.deepEqual(await startPurchase({ kind: 'pack', packId: 'regular-5', lang: 'en' }, go), {
    kind: 'go',
    url: 'https://checkout.stripe.com/c/pay',
  });
  assert.deepEqual(sent, [['/api/orders', { kind: 'pack', packId: 'regular-5', lang: 'en' }]]);
  const buy = (send) => startPurchase({ kind: 'waitlist_offer', lang: 'hr' }, send);
  assert.deepEqual(await buy(reply(409, { code: 'sold_out' })), { kind: 'refused', code: 'sold_out' });
  assert.deepEqual(await buy(reply(401)), { kind: 'signed-out' });
  for (const send of [reply(503), reply(500), reply(201, {}), reply(201, { url: 'javascript:alert(1)' }), down])
    assert.deepEqual(await buy(send), { kind: 'failed' });
});

test('the order id comes from the address, and only something that looks like an id', () => {
  assert.equal(orderIdFrom('?narudzba=or_abc-123'), 'or_abc-123');
  for (const search of ['', '?x=1', '?narudzba=', '?narudzba=a b', '?narudzba=<script>'])
    assert.equal(orderIdFrom(search), null);
});

test('payment is claimed only when the app says paid', async () => {
  assert.equal(await readOrder('or_1', reply(200, { status: 'paid', product_kind: 'pack' })).then(orderNotice), 'paid');
  for (const [send, notice] of [
    [reply(200, { status: 'pending' }), 'waiting'],
    [reply(200, { status: 'expired' }), 'waiting'],
    [reply(200, { status: 'failed' }), 'failed'],
    [reply(200, { status: 'refunded' }), 'unchecked'],
    [reply(200, {}), 'unchecked'],
    [reply(404), 'unchecked'],
    [reply(500), 'unchecked'],
    [down, 'unchecked'],
  ])
    assert.equal(orderNotice(await readOrder('or_1', send)), notice);
  assert.equal(await readOrder('or_1', reply(401)), 'signed-out');
});

const read = (file) => readFile(new URL(`../dist/${file}`, import.meta.url), 'utf8');

for (const [lang, file] of [
  ['hr', 'moj-racun/index.html'],
  ['en', 'en/my-account/index.html'],
]) {
  test(`${lang} account page carries the buying words`, async () => {
    const html = await read(file);
    const t = getCopy(lang).accountPage.buy;
    for (const s of [t.offerName, t.paid, t.waiting]) assert.ok(html.includes(s), s);
  });
}

for (const [lang, file] of [
  ['hr', 'paketi/index.html'],
  ['en', 'en/packs/index.html'],
]) {
  test(`${lang} packs page links to buying on the account page`, async () => {
    const html = await read(file);
    const link = new RegExp(`<a[^>]*href="${pathFor('account', lang)}"[^>]*data-buy-link`);
    assert.match(html, link);
  });
}
