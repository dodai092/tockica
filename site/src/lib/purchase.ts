// Buying on Moj račun: the app's /api/orders. The app decides who may buy what and at what price, and only its webhook
// grants anything, so this page never says a payment arrived unless the app says 'paid'. The names and prices shown come
// from the site's price list.
import { withBase } from './base.ts';
import type { Me, Pass } from './login.ts';
import { packs, regularPacks } from '../data/packs.ts';

export type Offer = { priceCents: number; validFrom: string; validTo: string; saleTo: string };
export type Shop = { offer: Offer | null; packs: { id: string; validDays: number }[] };
export type ForSale = { id: string; classes: number; priceEur: number; discountPct: number | null; validDays: number };
export type Purchase = { kind: 'pack' | 'waitlist_offer'; packId?: string; lang: 'hr' | 'en' };
export type Started =
  { kind: 'go'; url: string } | { kind: 'signed-out' } | { kind: 'refused'; code: string } | { kind: 'failed' };
export type Order = { status: string; productKind?: string } | 'signed-out' | null;
export type Notice = 'paid' | 'waiting' | 'failed' | 'unchecked';
export type CountWords = { pluralLocale: string; classOne: string; classFew: string; classMany: string };

type Send = (url: string, init?: RequestInit) => Promise<Pick<Response, 'status' | 'json'>>;

const READ_LIMIT_MS = 15_000;
const SEND_LIMIT_MS = 20_000;

// Not AbortSignal.timeout: older phones lack it.
const within = (ms: number) => {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
};
const get = (send: Send, path: string) =>
  send(withBase(path), { credentials: 'same-origin', signal: within(READ_LIMIT_MS) });

/** What the account can buy now. Null when the app cannot say, also while card payment is not set up: then nothing is offered. */
export async function readShop(send: Send = fetch): Promise<Shop | null> {
  try {
    const r = await get(send, '/api/orders');
    if (r.status !== 200) return null;
    const body = (await r.json()) as Shop;
    return Array.isArray(body?.packs) && body.offer !== undefined ? body : null;
  } catch {
    return null;
  }
}

/** Asks for a payment page. Nothing can have been charged unless the answer is 'go' and the buyer pays there. */
export async function startPurchase(purchase: Purchase, send: Send = fetch): Promise<Started> {
  try {
    const r = await send(withBase('/api/orders'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(purchase),
      credentials: 'same-origin',
      signal: within(SEND_LIMIT_MS),
    });
    if (r.status === 401) return { kind: 'signed-out' };
    const body = (await r.json()) as { url?: unknown; code?: unknown };
    if (r.status === 201 && typeof body.url === 'string' && body.url.startsWith('https://'))
      return { kind: 'go', url: body.url };
    if (r.status === 409 && typeof body.code === 'string') return { kind: 'refused', code: body.code };
    return { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

export async function readOrder(id: string, send: Send = fetch): Promise<Order> {
  try {
    const r = await get(send, `/api/orders/status?id=${encodeURIComponent(id)}`);
    if (r.status === 401) return 'signed-out';
    if (r.status !== 200) return null;
    const body = (await r.json()) as { status?: unknown; product_kind?: string };
    return typeof body.status === 'string' ? { status: body.status, productKind: body.product_kind } : null;
  } catch {
    return null;
  }
}

/** What to say about the order the buyer came back for. An expired order may still be paid, so it keeps waiting. */
export function orderNotice(order: Order): Notice {
  const status = order && order !== 'signed-out' ? order.status : '';
  if (status === 'paid') return 'paid';
  if (status === 'pending' || status === 'expired') return 'waiting';
  return status === 'failed' ? 'failed' : 'unchecked';
}

export function orderIdFrom(search: string): string | null {
  const id = new URLSearchParams(search).get('narudzba');
  return id && /^[\w-]{1,100}$/.test(id) ? id : null;
}

/** The site's price list, narrowed to what this account can buy. */
export function buyList(shop: Shop): { intro: ForSale[]; regular: ForSale[] } {
  const days = new Map(shop.packs.map((p) => [p.id, p.validDays]));
  const pick = (list: { id: string; classes: number; priceEur: number | null; discountPct?: number | null }[]) =>
    list.flatMap(({ id, classes, priceEur, discountPct = null }) => {
      const validDays = days.get(id);
      return validDays && priceEur !== null ? [{ id, classes, priceEur, discountPct, validDays }] : [];
    });
  return { intro: pick(packs), regular: pick(regularPacks) };
}

export function packName(classes: number, words: CountWords): string {
  const form = new Intl.PluralRules(words.pluralLocale).select(classes);
  const text = form === 'one' ? words.classOne : form === 'few' ? words.classFew : words.classMany;
  return text.replace('{n}', String(classes));
}

/** "7.1." in Croatian, "7 Jan" in English, from a "YYYY-MM-DD" studio day. */
export function shortDay(ymd: string, locale: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (locale.startsWith('hr')) return `${d}.${m}.`;
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    Date.UTC(y, m - 1, d)
  );
}

export const offerDays = (offer: Pick<Offer, 'validFrom' | 'validTo'>) =>
  Math.round((Date.parse(offer.validTo) - Date.parse(offer.validFrom)) / 86_400_000) + 1;

/** The balance card. A pass is shown with its dates before it starts too, so a buyer never sees only "0". */
export function balanceView(
  me: Pick<Me, 'credits' | 'pass'>,
  today: string
): ({ kind: 'pass'; extra: number } & Pass) | { kind: 'credits'; n: number } | null {
  const n = typeof me.credits === 'number' ? me.credits : null;
  if (me.pass && today <= me.pass.validTo) return { kind: 'pass', ...me.pass, extra: n ?? 0 };
  return n === null ? null : { kind: 'credits', n };
}
