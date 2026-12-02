// Stripe over fetch, no SDK (ADR 0010): the Checkout Session the buyer pays on, and the signed webhook that reports the
// payment. The webhook is the gateway handleCallback in orders.js expects. The seller's keys are handed in.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { OrderError, PAGE_AFTER_ORDER_SECONDS } from './orders.js';

const SESSIONS_URL = 'https://api.stripe.com/v1/checkout/sessions';
// Every request names its API version, so a change of the account's default cannot change what Stripe accepts.
const API_VERSION = '2026-09-30.endive';

export async function createCheckout({ secretKey, order, description, successUrl, cancelUrl, fetchFn = fetch }) {
  const form = new URLSearchParams({
    mode: 'payment',
    // Cards only (Apple Pay and Google Pay count as cards). A delayed method would report "paid" in another event.
    // payment_method_types was removed from Checkout in API 2026-09-30, Stripe now answers 400 to it.
    'allowed_payment_method_types[0]': 'card',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': String(order.amount_cents),
    'line_items[0][price_data][product_data][name]': description,
    'line_items[0][quantity]': '1',
    client_reference_id: order.id,
    'metadata[order_id]': order.id,
    // A minute past the order's own end, because Stripe refuses less than 30 minutes from its own clock.
    expires_at: String(Math.floor(new Date(order.expires_at).getTime() / 1000) + PAGE_AFTER_ORDER_SECONDS),
    success_url: successUrl,
    cancel_url: cancelUrl,
  });
  const unavailable = (why) => {
    console.error(`Stripe checkout for ${order.id} failed: ${why}`);
    return new OrderError('provider_unavailable');
  };
  let res;
  try {
    res = await fetchFn(SESSIONS_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${secretKey}`, 'stripe-version': API_VERSION, 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    throw unavailable(e.message);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.url) throw unavailable(`${res.status} ${data?.error?.message ?? ''}`);
  return { id: data.id, url: data.url };
}

/**
 * Closes a payment page so it can no longer be paid. False when Stripe refuses, which it does for a page that was paid,
 * or cannot be reached. Then the page has to count as one that may still be paid.
 */
export async function expireCheckout({ secretKey, sessionId, fetchFn = fetch }) {
  try {
    const res = await fetchFn(`${SESSIONS_URL}/${encodeURIComponent(sessionId)}/expire`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secretKey}`, 'stripe-version': API_VERSION },
      // Short: opening the new page follows in the same request, and Netlify cuts it at 10 s.
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) return true;
    const data = await res.json().catch(() => null);
    console.error(`Stripe did not close ${sessionId}: ${res.status} ${data?.error?.message ?? ''}`);
  } catch (e) {
    console.error(`Stripe did not close ${sessionId}: ${e.message}`);
  }
  return false;
}

// Stripe's scheme: the header is "t=<unix seconds>,v1=<hex hmac of 't.body'>", with one v1 per live secret.
function signed(body, header, secret, nowMs, toleranceSec) {
  const parts = String(header ?? '').split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!t || !(Math.abs(nowMs / 1000 - Number(t)) <= toleranceSec)) return false;
  const want = createHmac('sha256', secret).update(`${t}.${body}`).digest();
  return parts.some(([k, v]) => {
    if (k !== 'v1') return false;
    const got = Buffer.from(v ?? '', 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

export function stripeGateway({ webhookSecret, now = () => new Date(), toleranceSec = 300 }) {
  return {
    parse(body, headers) {
      const header = headers instanceof Headers ? headers.get('stripe-signature') : headers?.['stripe-signature'];
      if (!webhookSecret || !signed(body, header, webhookSecret, now().getTime(), toleranceSec)) return { valid: false };
      const { type, data } = JSON.parse(body);
      const s = data?.object;
      const result = (status, providerRef) => ({ valid: true, status, orderId: s.client_reference_id, amountCents: s.amount_total, providerRef });
      if (type === 'checkout.session.completed' && s.payment_status === 'paid') return result('succeeded', s.payment_intent);
      if (type === 'checkout.session.async_payment_failed') return result('failed', s.id);
      return { valid: true, ignore: true };
    },
  };
}
