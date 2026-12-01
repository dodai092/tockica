// Buying by card (ADR 0010). Thin: who may buy and at what price is createOrder in orders.js, what a payment grants is
// handleCallback, and stripe.js talks to Stripe. Coming back to the site grants nothing, only the signed webhook does.
import { createOrder, orderState, handleCallback, forSale, openPages, closeOrder, OrderError } from './orders.js';
import { createCheckout, expireCheckout, stripeGateway } from './stripe.js';
import { grantPackForOrder } from './credits.js';
import { inTransaction } from './db/tx.js';

const json = (body, status = 200) => Response.json(body, { status });
const only = (method, handler) => (req, session) => (req.method === method ? handler(req, session) : json({ error: `Use ${method}` }, 405));
const readJson = async (req) => (await req.json().catch(() => null)) ?? {};
const unavailable = () => json({ error: 'Card payment is not available right now' }, 503);
const OFFER_NAME = 'Waitlist ponuda';
// Money Stripe took that cannot be granted. Retrying cannot fix it, so it is settled by hand: refund in Stripe and the
// reversal in Blagajna.hr.
const BY_HAND = ['amount_mismatch', 'double_payment'];

/** Each seller's own Stripe account. The pilates trainer is added here with her keys (ADR 0009). */
export const sellerConfig = (env) => ({
  tockica: { secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET },
});
// Both keys or nothing: selling without the webhook secret would take money that is never granted.
const ready = (seller) => Boolean(seller.secretKey && seller.webhookSecret);

/**
 * GET answers what the account can buy now. POST { kind: 'pack' | 'waitlist_offer', packId?, lang? } answers the address
 * of Stripe's payment page. With no Stripe keys both are 503, so the site offers nothing it cannot sell.
 */
export const orderHandler = ({ db, now, siteUrl, env, fetchFn }) =>
  async (req, { accountId }) => {
    if (!['GET', 'POST'].includes(req.method)) return json({ error: 'Use GET or POST' }, 405);
    const sellers = sellerConfig(env);
    if (!ready(sellers.tockica)) return unavailable();
    if (req.method === 'GET') return json(await forSale(db, accountId, now()));
    const { kind, packId, lang } = await readJson(req);
    const site = (siteUrl || new URL(req.url).origin).replace(/\/$/, '');
    // The buyer comes back to their own language. The body only picks one of the two paths.
    const account = `${site}${lang === 'en' ? '/en/my-account' : '/moj-racun'}`;
    const wanted = { accountId, kind: typeof kind === 'string' ? kind : null, packId: typeof packId === 'string' ? packId : null };
    try {
      // The buyer left Stripe's page without paying and starts again. Outside the transaction, so no lock waits on Stripe.
      for (const old of await openPages(db, wanted, now())) {
        if (!(await expireCheckout({ secretKey: sellers.tockica.secretKey, sessionId: old.provider_session, fetchFn }))) {
          throw new OrderError(wanted.kind === 'pack' ? 'intro_used' : 'already_ordered');
        }
        await closeOrder(db, old.id);
      }
      const order = await inTransaction(db, (tx) => createOrder(tx, wanted, now()));
      const description = order.pack_id
        ? (await db.query('select name from packs where id = $1', [order.pack_id])).rows[0].name
        : OFFER_NAME;
      try {
        const { id, url } = await createCheckout({
          secretKey: sellers[order.seller].secretKey, order, description, fetchFn,
          successUrl: `${account}?narudzba=${order.id}`, cancelUrl: account,
        });
        await db.query('update orders set provider_session = $2 where id = $1', [order.id, id]);
        return json({ url }, 201);
      } catch (e) {
        // No payment page means nothing can be paid. Left pending, the order would block the next try.
        await db.query(`update orders set status = 'failed' where id = $1 and status = 'pending'`, [order.id]);
        throw e;
      }
    } catch (e) {
      if (e instanceof OrderError) return json({ error: 'That cannot be bought', code: e.code }, 409);
      throw e;
    }
  };

/** GET ?id=. The state of the rider's own order, for the page they come back to. */
export const orderStatusHandler = ({ db }) =>
  only('GET', async (req, { accountId }) => {
    const state = await orderState(db, new URL(req.url).searchParams.get('id') ?? '', accountId);
    return state ? json(state) : json({ error: 'No such order' }, 404);
  });

/** Stripe's webhook. The signature is over the raw text, so the body is not parsed first. */
export const stripeWebhookHandler = ({ db, now, env }) =>
  only('POST', async (req) => {
    const { webhookSecret } = sellerConfig(env).tockica;
    if (!webhookSecret) return unavailable();
    const body = await req.text();
    try {
      await handleCallback(db, stripeGateway({ webhookSecret, now }), { body, headers: req.headers }, now(), { pack: grantPackForOrder });
    } catch (e) {
      if (!(e instanceof OrderError)) throw e;
      if (e.code === 'bad_callback') return json({ error: 'Not a payment we know', code: e.code }, 400);
      if (e.code === 'unknown_order') {
        // A payment made outside this app, a Payment Link for example. An error answer would make Stripe retry and in
        // time switch the endpoint off, and then no card buyer would get anything.
        console.error(`Stripe payment with no order here, nothing granted: Stripe ${e.providerRef}`);
      } else if (BY_HAND.includes(e.code)) {
        console.error(`PAYMENT NOT GRANTED, refund by hand: ${e.code}, order ${e.orderId}, Stripe ${e.providerRef}`);
      } else throw e;
    }
    return json({ received: true });
  });
