// "Moj račun" (option B, own page with the next class first, 2026-11-27): the rider's bookings and waiting list places,
// cancelling and leaving, against the app's routes. The app's answers are faked, so every outcome can be driven. The
// browser's clock is set, so any build works. Needs a build (dist/).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';
import { fakeBookingApp, ME, PASSWORD } from './fake-booking-app.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const PORT = 4344;
const origin = `http://127.0.0.1:${PORT}`;
let browser;
let server;

before(async () => {
  browser = await chromium.launch();
  server = spawn('npx', ['--no-install', 'astro', 'preview', '--host', '127.0.0.1', '--port', String(PORT)], {
    cwd: root,
    stdio: 'ignore',
    detached: true,
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(origin)).ok) return;
    } catch {
      // still starting
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('preview did not start');
});

after(async () => {
  await browser?.close();
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
});

const NOW = new Date('2027-01-11T08:00:00+01:00');
const booking = (id, startsAt, bikeNo, cancelFreeUntil, name = 'Riders Room', instructor = 'Mirna') => ({
  id,
  classId: `c_${id}`,
  bikeNo,
  startsAt,
  name,
  instructor,
  cancelFreeUntil,
});
const FIRST = () => booking('bk_1', '2027-01-13T17:30:00+01:00', 7, '2027-01-13T11:30:00+01:00');
const SECOND = () => booking('bk_2', '2027-01-15T19:00:00+01:00', 12, '2027-01-15T13:00:00+01:00', 'ABS Spin', 'Ivana');
// Starts in four hours, so the free time has passed.
const LATE = () => booking('bk_1', '2027-01-11T12:00:00+01:00', 7, '2027-01-11T06:00:00+01:00');
const WAIT = () => ({
  classId: 'c_w',
  startsAt: '2027-01-14T18:30:00+01:00',
  name: 'Riders Room',
  instructor: 'Ivana',
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The account page with a fake booking app. Every POST waits until the test answers it with `answer(status, body)` or
 * `drop()`. `mine` is what GET /api/bookings returns, null makes it fail, 401 says the session is over.
 */
async function open({
  signedIn = true,
  mine,
  width = 390,
  path = '/moj-racun',
  me,
  shop,
  orders = [],
  now = NOW,
} = {}) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install({ time: now });
  const app = {
    posts: [],
    gets: 0,
    held: [],
    mine: mine === undefined ? { bookings: [FIRST(), SECOND()], waitlist: [WAIT()] } : mine,
  };
  app.login = await fakeBookingApp(page, { signedIn });
  // Buying. `shop` is what the account can buy (none: card payment is not set up), `orders` the order's answers in turn,
  // the last one repeating. `me` adds credits and a pass to the account.
  Object.assign(app, { me, shop, orders, bought: [], asked: 0, stripe: [] });
  if (me) await page.route('**/api/me', (route) => route.fulfill({ json: { ...ME, ...app.me } }));
  await page.route(/\/api\/orders(\/status.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/status')) {
      const answer = app.orders[Math.min(app.asked++, app.orders.length - 1)];
      return answer ? route.fulfill({ json: answer }) : route.fulfill({ status: 404, json: {} });
    }
    if (route.request().method() === 'GET')
      return app.shop ? route.fulfill({ json: app.shop }) : route.fulfill({ status: 503, json: {} });
    app.bought.push(route.request().postDataJSON());
    const [status, body] = await new Promise((r) => app.held.push(r));
    return status ? route.fulfill({ status, json: body }) : route.abort();
  });
  await page.route('https://checkout.stripe.test/**', (route) => {
    app.stripe.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>Stripe</title><p>pay here</p>' });
  });
  const hold = async (route) => {
    app.posts.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    const [status, body] = await new Promise((r) => app.held.push(r));
    return status ? route.fulfill({ status, json: body }) : route.abort();
  };
  await page.route('**/api/bookings', (route) => {
    app.gets += 1;
    if (app.mine === 401) return route.fulfill({ status: 401, json: {} });
    return app.mine ? route.fulfill({ json: app.mine }) : route.abort();
  });
  await page.route('**/api/bookings/cancel', hold);
  await page.route('**/api/waitlist/leave', hold);
  if (signedIn) await page.addInitScript(() => localStorage.setItem('tockica.login-hint', '1'));
  await page.goto(`${origin}${path}`);
  await page.waitForLoadState('load');
  const root_ = page.locator('[data-account]');
  const t = {
    page,
    app,
    errors,
    root: root_,
    next: root_.locator('[data-next]'),
    row: (id) => root_.locator(`[data-booking="${id}"]`),
    waitRow: root_.locator('[data-waiting="c_w"]'),
    button: (name, within = root_) => within.getByRole('button', { name, exact: true }),
    text: () => root_.innerText(),
    status: () => root_.locator('[data-account-status]').innerText(),
    until: async (fn, what) => {
      for (let i = 0; i < 100; i++) {
        if (await fn()) return;
        await wait(30);
      }
      assert.fail(`never: ${what}\n${await root_.innerText()}`);
    },
    shows: (s) => t.until(async () => (await t.text()).includes(s), s),
    says: (s) => t.until(async () => (await t.status()).includes(s), s),
    answer: async (status, body = {}) => {
      for (let i = 0; i < 100 && !app.held.length; i++) await wait(20);
      assert.ok(app.held.length, 'a request is waiting');
      app.held.shift()([status, body]);
      await wait(150);
    },
    drop: () => t.answer(0),
    /** Presses cancel on a booking and confirms. */
    cancel: async (id = 'bk_1') => {
      await root_.locator(`[data-booking="${id}"] [data-ask]`).click();
      await t.button('Da, otkaži').click();
      await t.until(() => app.posts.length >= 1, 'sent');
    },
    done: async () => {
      assert.deepEqual(errors, []);
      await page.close();
    },
  };
  return t;
}

test('a visitor who never signed in sees the login form and costs the app no request', async () => {
  const t = await open({ signedIn: false });
  await t.root.locator('input[name="email"]').waitFor({ state: 'visible' });
  await wait(400);
  assert.equal(t.app.gets, 0);
  assert.equal(t.app.login.calls.length, 0);
  await t.done();
});

test('signing in on the page shows the bookings', async () => {
  const t = await open({ signedIn: false });
  await t.root.locator('input[name="email"]').fill(ME.email);
  await t.root.locator('input[name="password"]').fill(PASSWORD);
  await t.root.locator('[data-login-submit]').click();
  await t.shows('Sljedeći događaj');
  assert.equal(await t.root.locator('input[name="email"]').isVisible(), false);
  await t.done();
});

for (const width of [390, 1280]) {
  test(`${width}px: the next class comes first, then the other bookings, the waiting list and the details`, async () => {
    const t = await open({ width });
    await t.shows('Bok, Ana.');
    const next = await t.next.innerText();
    for (const s of ['sri', '17:30', '7', 'Riders Room', 'Mirna']) assert.ok(next.includes(s), `${s} in ${next}`);
    assert.match(next, /Besplatno otkazivanje do .*13\. 01\..*11:30/);
    assert.equal(await t.row('bk_1').count(), 1);
    assert.match(await t.row('bk_2').innerText(), /19:00[\s\S]*ABS Spin · Bicikl 12 · Ivana/);
    assert.match(await t.waitRow.innerText(), /18:30[\s\S]*Riders Room · Ivana/);
    await t.shows('ana@example.com');
    assert.equal(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await t.done();
  });
}

test('cancel asks first: keeping sends nothing', async () => {
  const t = await open();
  await t.next.locator('[data-ask]').click();
  await t.shows('Otkazati bicikl 7? Bez naplate.');
  assert.equal(t.app.posts.length, 0);
  await t.button('Zadrži').click();
  assert.ok(!(await t.text()).includes('Otkazati bicikl'));
  assert.equal(t.app.posts.length, 0);
  assert.equal(await t.page.evaluate(() => document.activeElement?.hasAttribute('data-ask')), true, 'focus is back');
  await t.done();
});

test('cancel waits for the app, does not give up at 30 s, then removes the booking', async () => {
  const t = await open();
  await t.cancel();
  await t.says('Otkazujemo');
  assert.equal(await t.row('bk_2').locator('[data-ask]').isDisabled(), true, 'one thing at a time');
  assert.equal(await t.waitRow.locator('button').isDisabled(), true);
  await t.page.clock.fastForward(8500);
  await t.says('Još traje');
  await t.page.clock.fastForward(22000);
  await t.says('Otkazujemo');
  assert.equal(await t.row('bk_1').count(), 1, 'still there until the app confirms');
  t.app.mine = { bookings: [SECOND()], waitlist: [WAIT()] };
  await t.answer(200, { status: 'cancelled' });
  await t.says('Otkazano, bez naplate.');
  await t.until(async () => (await t.row('bk_1').count()) === 0, 'removed');
  assert.deepEqual(t.app.posts, [{ path: '/api/bookings/cancel', body: { id: 'bk_1' } }]);
  assert.equal(await t.row('bk_2').locator('[data-ask]').isDisabled(), false);
  await t.done();
});

test('under six hours: the card and the question say it is charged, and so does the result', async () => {
  const t = await open({ mine: { bookings: [LATE()], waitlist: [] } });
  await t.shows('manje od 6 sati');
  await t.next.locator('[data-ask]').click();
  await t.shows('Otkazati bicikl 7? Gubiš jedan dolazak.');
  await t.button('Da, otkaži').click();
  t.app.mine = { bookings: [], waitlist: [] };
  await t.answer(200, { status: 'late_cancel' });
  await t.says('Otkazano. Gubiš jedan dolazak.');
  await t.shows('Nemaš rezervacija.');
  await t.done();
});

test('the app decides what it costs: a late answer is shown even if the question said free', async () => {
  const t = await open();
  await t.cancel();
  await t.answer(200, { status: 'late_cancel' });
  await t.says('Gubiš jedan dolazak.');
  await t.done();
});

for (const [what, lose] of [
  ['the connection drops', (t) => t.drop()],
  ['the app answers 502', (t) => t.answer(502, {})],
  ['no answer for 45 s', async (t) => void (await t.page.clock.fastForward(45500))],
]) {
  test(`cancel, ${what}: it does not guess, and Check again only reads`, async () => {
    const t = await open();
    await t.cancel();
    await lose(t);
    await t.says('Ne znamo je li otkazivanje spremljeno');
    assert.equal(await t.row('bk_1').count(), 1);
    const gets = t.app.gets;
    t.app.mine = { bookings: [SECOND()], waitlist: [] };
    await t.button('Provjeri ponovno').click();
    await t.says('Rezervacija je otkazana.');
    assert.equal(t.app.gets, gets + 1);
    assert.equal(t.app.posts.length, 1, 'no second cancel request');
    await t.done();
  });
}

test('Check again: still booked stays unknown, and after 70 s it is safe to say it was not cancelled', async () => {
  const t = await open();
  await t.cancel();
  await t.drop();
  await t.says('Ne znamo');
  await t.button('Provjeri ponovno').click();
  await t.says('se još ne vidi');
  assert.equal(await t.row('bk_2').locator('[data-ask]').isDisabled(), true, 'still locked');
  await t.page.clock.fastForward(71000);
  await t.button('Provjeri ponovno').click();
  await t.says('Rezervacija nije otkazana.');
  assert.equal(await t.row('bk_2').locator('[data-ask]').isDisabled(), false);
  assert.equal(t.app.posts.length, 1);
  await t.done();
});

test('the class started while the answer was missing: gone from the list does not mean cancelled', async () => {
  const t = await open({ mine: { bookings: [LATE()], waitlist: [] } });
  await t.cancel();
  await t.drop();
  await t.says('Ne znamo');
  await t.page.clock.fastForward('04:01:00');
  t.app.mine = { bookings: [], waitlist: [] };
  await t.button('Provjeri ponovno').click();
  await t.says('više nije moguće otkazati');
  await t.done();
});

test('Check again that cannot read keeps it unknown', async () => {
  const t = await open();
  await t.cancel();
  await t.drop();
  await t.says('Ne znamo');
  t.app.mine = null;
  await t.button('Provjeri ponovno').click();
  await wait(300);
  await t.says('Ne znamo');
  assert.equal(await t.button('Provjeri ponovno').count(), 1);
  assert.equal(t.app.posts.length, 1);
  await t.done();
});

test('refused because it can no longer be cancelled: says so and reads the list again', async () => {
  const t = await open();
  await t.cancel();
  t.app.mine = { bookings: [SECOND()], waitlist: [] };
  await t.answer(409, { code: 'not_cancellable' });
  await t.says('više nije moguće otkazati');
  await t.until(async () => (await t.row('bk_1').count()) === 0, 'list read again');
  await t.done();
});

test('leaving the waiting list is one press', async () => {
  const t = await open();
  await t.waitRow.getByRole('button', { name: 'Makni me' }).click();
  await t.says('Mičemo te s liste');
  t.app.mine = { bookings: [FIRST()], waitlist: [] };
  await t.answer(200, { ok: true });
  await t.says('Više nisi na listi čekanja.');
  await t.until(async () => (await t.waitRow.count()) === 0, 'removed');
  assert.deepEqual(t.app.posts, [{ path: '/api/waitlist/leave', body: { classId: 'c_w' } }]);
  await t.done();
});

test('leaving, lost connection: Check again reads the list', async () => {
  const t = await open();
  await t.waitRow.getByRole('button', { name: 'Makni me' }).click();
  await t.drop();
  await t.says('Ne znamo jesi li još na listi');
  t.app.mine = { bookings: [FIRST()], waitlist: [] };
  await t.button('Provjeri ponovno').click();
  await t.says('Više nisi na listi čekanja.');
  assert.equal(t.app.posts.length, 1);
  await t.done();
});

test('a session that ended during a cancel: back to the login form', async () => {
  const t = await open();
  await t.cancel();
  await t.answer(401, {});
  await t.root.locator('input[name="email"]').waitFor({ state: 'visible' });
  assert.ok(!(await t.text()).includes('Riders Room'), 'nothing of the rider stays on screen');
  await t.done();
});

test('the list cannot be read: says so, and trying again works', async () => {
  const t = await open({ mine: null });
  await t.shows('Trenutno nije dostupno');
  assert.ok(!(await t.text()).includes('Nemaš rezervacija'), 'unknown is not empty');
  t.app.mine = { bookings: [FIRST()], waitlist: [] };
  await t.button('Pokušaj ponovno').click();
  await t.shows('Sljedeći događaj');
  await t.done();
});

test('nothing booked: says so and links to the schedule', async () => {
  const t = await open({ mine: { bookings: [], waitlist: [] } });
  await t.shows('Nemaš rezervacija.');
  assert.equal(await t.root.getByRole('link', { name: 'Pogledaj raspored' }).getAttribute('href'), '/raspored');
  await t.done();
});

test('only a waiting list place: no "nothing booked" box', async () => {
  const t = await open({ mine: { bookings: [], waitlist: [WAIT()] } });
  await t.shows('Lista čekanja');
  assert.ok(!(await t.text()).includes('Nemaš rezervacija'));
  await t.done();
});

test('log out is on the page and leaves nothing of the rider behind', async () => {
  const t = await open();
  await t.button('Odjava').click();
  await t.root.locator('input[name="email"]').waitFor({ state: 'visible' });
  const text = await t.text();
  assert.ok(!text.includes('ana@example.com') && !text.includes('Riders Room'), text);
  await t.done();
});

test('English page, desktop: the same in English', async () => {
  const t = await open({ path: '/en/my-account', width: 1280 });
  await t.shows('Hi, Ana.');
  assert.match(await t.next.innerText(), /Free cancellation until/);
  await t.next.locator('[data-ask]').click();
  await t.shows('Cancel bike 7? No charge.');
  await t.button('Yes, cancel').click();
  await t.answer(200, { status: 'cancelled' });
  await t.says('Cancelled, no charge.');
  await t.done();
});

test('the page is hidden from search in both languages', async () => {
  for (const path of ['/moj-racun', '/en/my-account']) {
    const html = await (await fetch(origin + path)).text();
    assert.match(html, /<meta (?=[^>]*name="robots")[^>]*content="noindex/, path);
  }
});

const OFFER = { priceCents: 9900, validFrom: '2027-01-07', validTo: '2027-02-05', saleTo: '2026-12-31' };
const PASS = { validFrom: '2027-01-07', validTo: '2027-02-05' };
const SHOP = () => ({
  offer: OFFER,
  packs: ['intro-1', 'intro-3', 'regular-1', 'regular-3', 'regular-5', 'regular-9', 'regular-12'].map((id) => ({
    id,
    validDays: 40,
  })),
});
const DECEMBER = new Date('2026-12-22T10:00:00+01:00');
const nothingBooked = { bookings: [], waitlist: [] };
const buying = (extra) =>
  open({ now: DECEMBER, mine: nothingBooked, me: { credits: 0, pass: null }, shop: SHOP(), ...extra });

for (const width of [390, 1280]) {
  test(`${width}px: the balance, then the offer, then the packs with their length, with no sideways scroll`, async () => {
    const t = await buying({ width });
    await t.shows('Kupi za 99 €');
    const text = await t.text();
    const order = ['Tvoji dolasci', 'Samo do 31.12.', 'Za prvi put', 'Prvi put, 1 dolazak', 'Paketi', '12 dolazaka'];
    assert.deepEqual(
      [...order].sort((a, b) => text.indexOf(a) - text.indexOf(b)),
      order
    );
    assert.ok(
      order.every((s) => text.includes(s)),
      text
    );
    for (const s of [
      'trebaš dolazak ili Waitlist ponudu',
      'vrijedi 40 dana',
      '11% povoljnije',
      'Rok se računa od 7.1.',
    ])
      assert.ok(text.includes(s), s);
    assert.equal(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await t.done();
  });
}

test('with card payment not set up, nothing is offered and the page works as before', async () => {
  const t = await open({ me: { credits: 2, pass: null } });
  await t.shows('Sljedeći događaj');
  await t.shows('Tvoji dolasci');
  assert.equal(await t.root.locator('[data-buy]').count(), 0);
  await t.done();
});

test('a pass bought for later shows its dates, not a zero, and the offer is gone', async () => {
  const t = await buying({ me: { credits: 0, pass: PASS }, shop: { ...SHOP(), offer: null } });
  await t.shows('Neograničeno');
  await t.shows('od 7.1. do 5.2.');
  assert.equal(await t.root.locator('[data-offer]').count(), 0);
  assert.equal(
    await t.root
      .locator('[data-balance]')
      .innerText()
      .then((s) => /\b0\b/.test(s)),
    false
  );
  await t.done();
});

test('the header shows unlimited for a pass that has not started yet', async () => {
  const t = await buying({ me: { credits: 0, pass: PASS }, shop: { ...SHOP(), offer: null } });
  await t.shows('od 7.1. do 5.2.');
  await t.until(async () => /neograni/i.test(await header(t)), 'unlimited in the header');
  assert.equal(await t.page.locator('#header [data-credits-infinity]').isVisible(), true);
  await t.done();
});

test('buying sends one request, locks the other buttons, and goes to Stripe', async () => {
  const t = await buying();
  const first = t.root.locator('[data-buy="regular-5"]');
  await first.click();
  await t.until(async () => (await first.innerText()) === 'Otvaramo plaćanje…', 'says it is opening');
  assert.equal(await t.root.locator('[data-buy]:enabled').count(), 0);
  await t.answer(201, { url: 'https://checkout.stripe.test/pay' });
  await t.page.waitForURL('https://checkout.stripe.test/pay');
  assert.deepEqual(t.app.bought, [{ kind: 'pack', packId: 'regular-5', lang: 'hr' }]);
  await t.done();
});

for (const [what, answer, says] of [
  ['the offer is already open', [409, { code: 'already_ordered' }], 'Kupnja ponude je već započeta'],
  ['Stripe is down', [409, { code: 'provider_unavailable' }], 'Ništa nije naplaćeno'],
  ['the connection drops', [0, {}], 'Ništa nije naplaćeno'],
]) {
  test(`buying, ${what}: says why, and the buttons work again`, async () => {
    const t = await buying();
    await t.root.locator('[data-buy="offer"]').click();
    await t.answer(...answer);
    await t.shows(says);
    await t.until(async () => (await t.root.locator('[data-buy]:disabled').count()) === 0, 'enabled again');
    assert.equal(await t.page.evaluate(() => document.activeElement?.hasAttribute('data-buy-error')), true);
    assert.deepEqual(t.app.bought, [{ kind: 'waitlist_offer', lang: 'hr' }]);
    await t.done();
  });
}

const notice = (t) => t.root.locator('[data-purchase-notice]');
const header = (t) => t.page.locator('#header [data-credits-spoken]').textContent();
const BACK = '/moj-racun?narudzba=or_1';

test('back from Stripe: it waits until the app says paid, and only then says so', async () => {
  const pending = { status: 'pending', product_kind: 'waitlist_offer' };
  const t = await buying({ path: BACK, orders: [pending, pending, { ...pending, status: 'paid' }] });
  await t.until(async () => (await notice(t).innerText()).includes('Čekamo potvrdu uplate'), 'waiting');
  assert.ok(!(await t.text()).includes('Uplata je primljena'));
  await t.until(async () => (await header(t)).startsWith('0 '), 'zero in the header before paying');
  t.app.me = { credits: 0, pass: PASS };
  for (let i = 0; i < 2; i++) {
    await wait(200);
    await t.page.clock.fastForward(3100);
  }
  await t.until(async () => (await notice(t).innerText()).includes('Uplata je primljena'), 'paid');
  await t.until(
    async () => (await notice(t).innerText()).includes('Waitlist ponuda je tvoja od 7.1. do 5.2.'),
    'the dates'
  );
  await t.shows('Neograničeno');
  await t.until(async () => /neograni/i.test(await header(t)), 'the header follows the payment, without a reload');
  assert.equal(t.app.asked, 3);
  await t.done();
});

test('still not paid after the checks: it stops asking, and Check again asks once', async () => {
  const t = await buying({ path: BACK, orders: [{ status: 'pending', product_kind: 'pack' }] });
  for (let i = 0; i < 8; i++) {
    await wait(150);
    await t.page.clock.fastForward(3100);
  }
  assert.equal(t.app.asked, 5);
  const again = t.button('Provjeri ponovno');
  assert.equal(await again.isEnabled(), true);
  await again.click();
  await t.until(() => t.app.asked === 6, 'one more');
  await wait(300);
  assert.equal(t.app.asked, 6);
  assert.ok(!(await t.text()).includes('Uplata je primljena'));
  await t.done();
});

test('an order the app does not know is never called paid', async () => {
  const t = await buying({ path: BACK, orders: [] });
  await t.until(async () => (await notice(t).innerText()).includes('Ne možemo provjeriti uplatu'), 'unchecked');
  assert.ok(!(await t.text()).includes('Uplata je primljena'));
  await t.done();
});

test('English: buying asks for the English page and the words are English', async () => {
  const t = await buying({ path: '/en/my-account' });
  await t.shows('Buy for €99');
  await t.shows('First time, 1 class');
  await t.root.locator('[data-buy="intro-1"]').click();
  await t.until(() => t.app.bought.length === 1, 'sent');
  assert.deepEqual(t.app.bought, [{ kind: 'pack', packId: 'intro-1', lang: 'en' }]);
  await t.answer(409, { code: 'intro_used' });
  await t.shows('You cannot buy this first time pack now');
  await t.done();
});
