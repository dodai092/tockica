// The Stripe adapter: Checkout Session creation and the signed webhook (ADR 0010). No network and no Stripe account:
// the bodies are signed here the way Stripe documents it, and fetch is a fake that records what would be sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createCheckout, expireCheckout, stripeGateway } from '../server/stripe.js';
import { OrderError } from '../server/orders.js';

const SECRET = 'whsec_test';
const NOW = new Date('2026-12-22T10:00:00Z');
const T = NOW.getTime() / 1000;
const sign = (body, t = T, secret = SECRET) => createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
const gateway = stripeGateway({ webhookSecret: SECRET, now: () => NOW });
const headersFor = (body, t = T) => ({ 'stripe-signature': `t=${t},v1=${sign(body, t)}` });
const event = (type, object) => JSON.stringify({ type, data: { object } });
const session = { id: 'cs_1', client_reference_id: 'or_1', amount_total: 6500, payment_intent: 'pi_1', payment_status: 'paid' };
const completed = event('checkout.session.completed', session);

test('a correctly signed completed session parses to succeeded', () => {
  const want = { valid: true, status: 'succeeded', orderId: 'or_1', amountCents: 6500, providerRef: 'pi_1' };
  assert.deepEqual(gateway.parse(completed, headersFor(completed)), want);
  // The router hands over a Headers object, and Stripe sends two signatures while a secret is being rotated.
  const rotated = new Headers({ 'Stripe-Signature': `t=${T},v1=${sign(completed, T, 'whsec_old')},v1=${sign(completed)}` });
  assert.deepEqual(gateway.parse(completed, rotated), want);
});

test('a wrong, changed or missing signature is invalid', () => {
  for (const headers of [
    { 'stripe-signature': `t=${T},v1=${sign(completed, T, 'whsec_other')}` },
    headersFor(completed.replace('6500', '1')),
    { 'stripe-signature': `t=${T},v1=abc` },
    { 'stripe-signature': `v1=${sign(completed)}` },
    { 'stripe-signature': 'nonsense' },
    {},
    undefined,
  ]) assert.deepEqual(gateway.parse(completed, headers), { valid: false });
});

test('a signature more than 5 minutes off is invalid', () => {
  for (const t of [T - 301, T + 301]) assert.deepEqual(gateway.parse(completed, headersFor(completed, t)), { valid: false });
  assert.equal(gateway.parse(completed, headersFor(completed, T - 299)).valid, true);
});

test('a failed delayed payment parses to failed, with the session as its reference', () => {
  const body = event('checkout.session.async_payment_failed', { ...session, payment_status: 'unpaid' });
  assert.deepEqual(gateway.parse(body, headersFor(body)), { valid: true, status: 'failed', orderId: 'or_1', amountCents: 6500, providerRef: 'cs_1' });
});

test('an unpaid completed session and other event types are ignored', () => {
  for (const body of [event('checkout.session.completed', { ...session, payment_status: 'unpaid' }), event('payment_intent.created', { id: 'pi_1' })]) {
    assert.deepEqual(gateway.parse(body, headersFor(body)), { valid: true, ignore: true });
  }
});

const order = { id: 'or_1', amount_cents: 6500, expires_at: new Date('2026-12-22T10:30:00.400Z') };
const args = { secretKey: 'sk_test_x', order, description: '5 dolazaka', successUrl: 'https://x.test/moj-racun?narudzba=or_1', cancelUrl: 'https://x.test/moj-racun' };

test('createCheckout sends the amount, order id and expiry, and returns the url', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push({ url, init }); return Response.json({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' }); };
  assert.deepEqual(await createCheckout({ ...args, fetchFn }), { id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
  const [{ url, init }] = sent;
  assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authorization, 'Bearer sk_test_x');
  assert.equal(init.headers['content-type'], 'application/x-www-form-urlencoded');
  // Pinned, so a change of the account's default API version cannot change what Stripe accepts.
  assert.equal(init.headers['stripe-version'], '2026-09-30.endive');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), {
    mode: 'payment',
    // Stripe removed payment_method_types from Checkout in API 2026-09-30 (a 400 error found in the sandbox 2026-12-02).
    'allowed_payment_method_types[0]': 'card',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': '6500',
    'line_items[0][price_data][product_data][name]': '5 dolazaka',
    'line_items[0][quantity]': '1',
    client_reference_id: 'or_1',
    'metadata[order_id]': 'or_1',
    // The order's own end plus a minute, in whole seconds: Stripe wants at least 30 minutes.
    expires_at: String(Math.floor(Date.parse('2026-12-22T10:31:00Z') / 1000)),
    success_url: args.successUrl,
    cancel_url: args.cancelUrl,
  });
});

test('createCheckout says provider_unavailable when Stripe refuses or cannot be reached, and logs why', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...a) => logged.push(a.join(' ')));
  for (const fetchFn of [async () => Response.json({ error: { message: 'No such key' } }, { status: 401 }), async () => { throw new TypeError('fetch failed'); }]) {
    await assert.rejects(createCheckout({ ...args, fetchFn }), (e) => e instanceof OrderError && e.code === 'provider_unavailable');
  }
  assert.match(logged.join('\n'), /401.*No such key/s);
  assert.match(logged.join('\n'), /fetch failed/);
  assert.doesNotMatch(logged.join('\n'), /sk_test_x/);
});

test('expireCheckout closes the session, and says no when Stripe refuses or cannot be reached', async (t) => {
  t.mock.method(console, 'error', () => {});
  const sent = [];
  const close = (answer) => expireCheckout({ secretKey: 'sk_test_x', sessionId: 'cs_1', fetchFn: async (url, init) => (sent.push([url, init.method, init.headers.authorization, init.headers['stripe-version']]), answer()) });
  assert.equal(await close(() => Response.json({ status: 'expired' })), true);
  assert.deepEqual(sent[0], ['https://api.stripe.com/v1/checkout/sessions/cs_1/expire', 'POST', 'Bearer sk_test_x', '2026-09-30.endive']);
  assert.equal(await close(() => Response.json({ error: { message: 'not open' } }, { status: 400 })), false);
  assert.equal(await close(() => { throw new Error('offline'); }), false);
});
