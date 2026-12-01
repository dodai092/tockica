// The owner adds credits and grants the Waitlist offer pass by hand, for bank transfers (ADR 0004, update 2026-12-01).
// This ships with one login factor, so each grant and its log row commit together or not at all.
import { newId } from '../../prototype/src/model.js';
import { studioTime } from '../../prototype/src/time.js';
import { balance } from '../../prototype/src/ledger.js';
import { addLegacyClasses } from './credits.js';
import { OFFER } from './offer.js';
import { isRealDay } from './signup.js';
import { inTransaction } from './db/tx.js';
import { runInStore } from './db/unit-of-work.js';

const MAX_CLASSES = 50;
const MAX_REASON = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const json = (body, status = 200) => Response.json(body, { status });
const refuse = (status, code) => json({ error: 'That cannot be done', code }, status);
const only = (method, handler) => (req, session) => (req.method === method ? handler(req, session) : json({ error: `Use ${method}` }, 405));
const readJson = async (req) => (await req.json().catch(() => null)) ?? {};
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const cleanEmail = (v) => text(v).toLowerCase();
const validReason = (v) => v.length >= 1 && v.length <= MAX_REASON;
const accountByEmail = async (db, email) => (await db.query('select id, name, email from accounts where lower(email) = $1', [email])).rows[0] ?? null;

const log = (tx, type, accountId, detail, staffId, now) =>
  tx.query('insert into staff_log (type, account_id, detail, staff_id, at) values ($1, $2, $3, $4, $5)',
    [type, accountId, JSON.stringify(detail), staffId, now.toISOString()]);

/** GET ?email=. What that email holds: the account if any, usable credits, a paid pass, and credits still waiting. */
export const creditLookupHandler = ({ db, now }) =>
  only('GET', async (req) => {
    const email = cleanEmail(new URL(req.url).searchParams.get('email'));
    if (!EMAIL.test(email)) return refuse(400, 'bad_email');
    const account = await accountByEmail(db, email);
    let credits = 0;
    let pass = null;
    if (account) {
      await inTransaction(db, (tx) => runInStore(tx, { accountId: account.id }, (store) => {
        credits = balance(store, account.id, now());
        const p = store.passes[0];
        pass = p ? { validFrom: p.validFrom, validTo: p.validTo } : null;
      }));
    }
    const waiting = (await db.query('select classes, expires_at from legacy_packs where email = $1 and claimed_by is null order by expires_at, id', [email])).rows;
    return json({
      account: account && { name: account.name, email: account.email },
      credits,
      pass,
      waiting: waiting.map((w) => ({ classes: w.classes, expiresOn: studioTime.localDate(new Date(w.expires_at).toISOString()) })),
    });
  });

/** POST { email, classes, expiresOn, reason }. With no account yet the credits wait for a signup with that email. */
export const creditAddHandler = ({ db, now }) =>
  only('POST', async (req, session) => {
    const body = await readJson(req);
    const email = cleanEmail(body.email);
    const reason = text(body.reason);
    const { classes, expiresOn } = body;
    if (!EMAIL.test(email)) return refuse(400, 'bad_email');
    if (!Number.isInteger(classes) || classes < 1 || classes > MAX_CLASSES) return refuse(400, 'bad_classes');
    if (!isRealDay(text(expiresOn)) || expiresOn < studioTime.localDate(now().toISOString())) return refuse(400, 'bad_date');
    if (!validReason(reason)) return refuse(400, 'bad_reason');
    const waiting = await inTransaction(db, async (tx) => {
      const account = await accountByEmail(tx, email);
      await addLegacyClasses(tx, { email, classes, expiresOn }, now());
      await log(tx, 'credit_add', account?.id ?? null, { email, reason, classes, expiresOn }, session.staffId, now());
      return !account;
    });
    return json({ ok: true, waiting }, 201);
  });

/** POST { email, reason }. The Waitlist offer paid outside the site: the same pass a card payment gives, with no order. */
export const passGrantHandler = ({ db, now }) =>
  only('POST', async (req, session) => {
    const body = await readJson(req);
    const email = cleanEmail(body.email);
    const reason = text(body.reason);
    if (!EMAIL.test(email)) return refuse(400, 'bad_email');
    if (!validReason(reason)) return refuse(400, 'bad_reason');
    const account = await accountByEmail(db, email);
    if (!account) return refuse(404, 'no_account');
    const validFrom = OFFER.validFrom;
    const validTo = studioTime.addDays(OFFER.validFrom, OFFER.days - 1);
    try {
      await inTransaction(db, async (tx) => {
        await tx.query(
          `insert into passes (id, account_id, kind, valid_from, valid_to, price_cents, paid_on, note)
           values ($1, $2, 'waitlist_offer', $3, $4, $5, $6, $7)`,
          [newId('ps'), account.id, validFrom, validTo, OFFER.priceCents, studioTime.localDate(now().toISOString()), reason]);
        await log(tx, 'pass_grant', account.id, { email, reason, validFrom, validTo }, session.staffId, now());
      });
    } catch (e) {
      if (/passes_one_offer_per_account/.test(`${e.constraint ?? ''} ${e.message}`)) return refuse(409, 'already_has_pass');
      throw e;
    }
    return json({ ok: true }, 201);
  });

/** GET. The last 50 grants, newest first, with who made each. */
export const creditLogHandler = ({ db }) =>
  only('GET', async () => {
    const { rows } = await db.query(
      `select l.type, l.at, l.detail, s.name as staff from staff_log l left join staff s on s.id = l.staff_id
        where l.type in ('credit_add', 'pass_grant') order by l.at desc, l.id desc limit 50`);
    return json({ entries: rows.map((r) => ({ type: r.type, at: new Date(r.at).toISOString(), staff: r.staff, ...JSON.parse(r.detail) })) });
  });
