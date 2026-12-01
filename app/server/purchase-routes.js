// Buying by card (ADR 0010). Thin: who may buy and at what price is createOrder in orders.js, what a payment grants is
// handleCallback, and stripe.js talks to Stripe. Coming back to the site grants nothing, only the signed webhook does.
import { createOrder, orderState, handleCallback, OrderError } from './orders.js';
import { createCheckout, stripeGateway } from './stripe.js';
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

/** POST { kind: 'pack' | 'waitlist_offer', packId? }. Answers the address of Stripe's payment page. */
export const orderHandler = ({ db, now, siteUrl, env, fetchFn }) =>
  only('POST', async (req, { accountId }) => {
    const sellers = sellerConfig(env);
    if (!ready(sellers.tockica)) return unavailable();
    const { kind, packId } = await readJson(req);
    const site = (siteUrl || new URL(req.url).origin).replace(/\/$/, '');
    try {
      const order = await inTransaction(db, (tx) =>
        createOrder(tx, { accountId, kind, packId: typeof packId === 'string' ? packId : null }, now()));
      const description = order.pack_id
        ? (await db.query('select name from packs where id = $1', [order.pack_id])).rows[0].name
        : OFFER_NAME;
      try {
        const { url } = await createCheckout({
          secretKey: sellers[order.seller].secretKey, order, description, fetchFn,
          successUrl: `${site}/moj-racun?narudzba=${order.id}`, cancelUrl: `${site}/moj-racun`,
        });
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
  });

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
      if (!BY_HAND.includes(e.code)) throw e;
      console.error(`PAYMENT NOT GRANTED, refund by hand: ${e.code}, order ${e.orderId}, Stripe ${e.providerRef}`);
    }
    return json({ received: true });
  });
