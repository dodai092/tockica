// The purchase flow (plan update 2026-11-17 section 2.10). The server sets the price and decides who may buy, the payment
// provider's callback grants what was bought, and coming back to the site grants nothing.
// The gateway is a small interface (stripe.js implements it):
//   gateway.parse(body, headers) -> { valid, providerRef, orderId, amountCents, status: 'succeeded' | 'failed' }
//                                or { valid: true, ignore: true }
// A paid pack is granted by the function handed in as grants.pack (credits.js grantPackForOrder) inside the same transaction.
import { newId } from '../../prototype/src/model.js';
import { studioTime } from '../../prototype/src/time.js';
import { OFFER } from './offer.js';
import { inTransaction } from './db/tx.js';

const ORDER_MINUTES = 30;
/** Stripe's page stays payable this long after the order's own end (see createCheckout). */
export const PAGE_AFTER_ORDER_SECONDS = 60;

export class OrderError extends Error {
  constructor(code, details) {
    super(code);
    this.code = code;
    Object.assign(this, details); // orderId and providerRef, when a payment has to be found by hand
  }
}

const clash = (e, name) => new RegExp(name).test(`${e.constraint ?? ''} ${e.message}`);
const studioDay = (when) => studioTime.localDate(new Date(when).toISOString());

// The Intro pack rule (CONTEXT.md): each one once per account, and none after a regular pack was bought. A lot counts
// as well as an order, so a pack granted without a card order is seen too.
// For the list of what can be bought, an unpaid order with a payment page does not count: buying again closes that page.
async function introUsed(db, accountId, packId, { listing = false } = {}) {
  const { rows } = await db.query(
    `select 1 from orders o join packs p on p.id = o.pack_id
      where o.account_id = $1
        and ((o.pack_id = $2 and (o.status = 'paid' or (o.status = 'pending' and not ($3 and o.provider_session is not null))))
             or (not p.intro and o.status = 'paid'))
     union all
     select 1 from lots l join packs p on p.id = l.pack_id
      where l.account_id = $1 and l.origin = 'purchase' and (l.pack_id = $2 or not p.intro)
     limit 1`,
    [accountId, packId, listing]
  );
  return rows.length > 0;
}

/** Why this account cannot buy the offer today, or null when it can. */
async function offerRefusal(db, account, today) {
  if (!account.waitlist_joined_at || studioDay(account.waitlist_joined_at) > OFFER.joinDeadline) return 'not_eligible';
  if (today > OFFER.saleTo) return 'sale_closed';
  // The owner may have granted it by hand, for a bank transfer.
  if ((await db.query(`select 1 from passes where account_id = $1 and kind = 'waitlist_offer'`, [account.id])).rows.length) return 'already_has_pass';
  const s = (
    await db.query(
      `select max_passes,
              (select count(*)::int from passes where kind = 'waitlist_offer')
              + (select count(*)::int from orders where product_kind = 'waitlist_offer' and status = 'pending') as taken
       from settings`
    )
  ).rows[0];
  return s.max_passes !== null && s.taken >= s.max_passes ? 'sold_out' : null;
}

/** What this account can buy now. The same rules createOrder refuses by, so a button is not offered to be refused. */
export async function forSale(db, accountId, now = new Date()) {
  const account = (await db.query('select id, waitlist_joined_at from accounts where id = $1', [accountId])).rows[0];
  const open = !(await offerRefusal(db, account, studioDay(now)));
  const packs = (await db.query('select id, valid_days, intro from packs where active order by id')).rows;
  const buyable = [];
  for (const p of packs) if (!p.intro || !(await introUsed(db, accountId, p.id, { listing: true }))) buyable.push({ id: p.id, validDays: p.valid_days });
  return {
    offer: open
      ? { priceCents: OFFER.priceCents, validFrom: OFFER.validFrom, validTo: studioTime.addDays(OFFER.validFrom, OFFER.days - 1), saleTo: OFFER.saleTo }
      : null,
    packs: buyable,
  };
}

/**
 * This account's payment pages for the offer or an intro pack that can still be paid. Left open, they would block buying
 * it again. A regular pack blocks nothing, so its pages are left alone.
 */
export async function openPages(db, { accountId, kind, packId }, now = new Date()) {
  const { rows } = await db.query(
    `select o.id, o.provider_session from orders o left join packs p on p.id = o.pack_id
      where o.account_id = $1 and o.product_kind = $2 and o.pack_id is not distinct from $3
        and (o.product_kind = 'waitlist_offer' or p.intro)
        and o.status in ('pending', 'expired') and o.provider_session is not null and o.expires_at > $4`,
    [accountId, kind, kind === 'pack' ? packId : null, new Date(now.getTime() - PAGE_AFTER_ORDER_SECONDS * 1000).toISOString()]
  );
  return rows;
}

/** The order's page can no longer be paid. */
export async function closeOrder(db, orderId) {
  await db.query(`update orders set status = 'failed' where id = $1 and status in ('pending', 'expired')`, [orderId]);
}

/** The caller wraps this in a transaction, so two orders from one account, and the offer's cap, take turns. */
export async function createOrder(db, { accountId, kind, packId }, now = new Date()) {
  const today = studioDay(now);
  const account = (await db.query('select id, waitlist_joined_at from accounts where id = $1 for update', [accountId])).rows[0];
  if (!account) throw new OrderError('not_eligible');
  // This account's own unpaid orders past their time, without waiting for the sweep.
  await db.query(`update orders set status = 'expired' where account_id = $1 and status = 'pending' and expires_at <= $2`, [accountId, now.toISOString()]);
  let amount;
  let pack = null;
  if (kind === 'waitlist_offer') {
    await db.query('select 1 from settings for update');
    const no = await offerRefusal(db, account, today);
    if (no) throw new OrderError(no);
    amount = OFFER.priceCents;
  } else if (kind === 'pack') {
    pack = (await db.query('select id, price_cents, intro from packs where id = $1 and active', [packId])).rows[0];
    if (!pack) throw new OrderError('unknown_pack');
    if (pack.intro && (await introUsed(db, accountId, pack.id))) throw new OrderError('intro_used');
    amount = pack.price_cents;
  } else {
    throw new OrderError('unknown_pack');
  }
  try {
    const expires = new Date(now.getTime() + ORDER_MINUTES * 60_000).toISOString();
    return (
      await db.query(
        `insert into orders (id, account_id, product_kind, pack_id, amount_cents, expires_at, created_at)
         values ($1, $2, $3, $4, $5, $6, $7) returning *`,
        [newId('or'), accountId, kind, pack?.id ?? null, amount, expires, now.toISOString()]
      )
    ).rows[0];
  } catch (e) {
    if (clash(e, 'orders_one_open_offer')) throw new OrderError('already_ordered');
    throw e;
  }
}

/** Orders still pending after their time are expired. Money that arrives later is still granted. */
export async function expireOrders(db, now = new Date()) {
  const r = await db.query(`update orders set status = 'expired' where status = 'pending' and expires_at <= $1 returning id`, [now.toISOString()]);
  return r.rows.length;
}

/** What the page the customer returns to reads. It never grants anything, and shows only the account's own order. */
export async function orderState(db, orderId, accountId) {
  return (await db.query('select id, status, product_kind, amount_cents from orders where id = $1 and account_id = $2', [orderId, accountId])).rows[0] ?? null;
}

/**
 * The provider's callback. An unsigned body is refused and not stored: the address is open to anyone, and payment_events
 * cannot be deleted from. A signed body is stored first, whatever happens next. Then the order and the amount are checked, and the payment, the order's state and the grant are written together or not at all.
 * A callback with a provider reference seen before changes nothing.
 */
export async function handleCallback(db, gateway, { body, headers }, now = new Date(), grants = {}) {
  let ev;
  try {
    ev = gateway.parse(body, headers);
  } catch {
    ev = { valid: false };
  }
  if (!ev.valid) throw new OrderError('bad_callback');
  await db.query('insert into payment_events (provider_ref, body) values ($1, $2)', [ev.providerRef ?? null, body]);
  if (ev.ignore) return { ignored: true }; // a signed event that reports no payment

  return inTransaction(db, async (tx) => {
    const order = (await tx.query('select * from orders where id = $1 for update', [ev.orderId])).rows[0];
    if (!order) throw new OrderError('unknown_order', { providerRef: ev.providerRef });
    const found = { orderId: order.id, providerRef: ev.providerRef };
    if (ev.amountCents !== order.amount_cents) throw new OrderError('amount_mismatch', found);
    if ((await tx.query('select 1 from payments where provider_ref = $1', [ev.providerRef])).rows.length) {
      return { duplicate: true, orderId: order.id };
    }
    const day = studioDay(now);
    const pay = (status) =>
      tx.query(
        `insert into payments (id, order_id, provider_ref, amount_cents, status, paid_at) values ($1, $2, $3, $4, $5, $6)`,
        [newId('pay'), order.id, ev.providerRef, order.amount_cents, status, status === 'succeeded' ? now.toISOString() : null]
      );

    if (ev.status === 'failed') {
      await pay('failed');
      await tx.query(`update orders set status = 'failed' where id = $1 and status = 'pending'`, [order.id]);
      return { duplicate: false, orderId: order.id, status: 'failed' };
    }

    try {
      await pay('succeeded');
    } catch (e) {
      if (clash(e, 'payments_one_success_per_order')) throw new OrderError('double_payment', found);
      throw e;
    }
    await tx.query(`update orders set status = 'paid' where id = $1`, [order.id]);
    if (order.product_kind === 'waitlist_offer') {
      try {
        await tx.query(
          `insert into passes (id, account_id, kind, valid_from, valid_to, price_cents, order_id, paid_on)
           values ($1, $2, 'waitlist_offer', $3, $4, $5, $6, $7)`,
          [
            newId('ps'),
            order.account_id,
            OFFER.validFrom,
            studioTime.addDays(OFFER.validFrom, OFFER.days - 1),
            order.amount_cents,
            order.id,
            day,
          ]
        );
      } catch (e) {
        if (clash(e, 'passes_one_offer_per_account')) throw new OrderError('double_payment', found);
        throw e;
      }
    } else if (grants.pack) {
      await grants.pack(tx, order, now);
    } else {
      throw new OrderError('pack_grant_missing');
    }
    return { duplicate: false, orderId: order.id, status: 'paid' };
  });
}
