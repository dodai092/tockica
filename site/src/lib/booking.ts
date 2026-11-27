// The site's side of booking (the app's /api/bookings and /api/waitlist). A press must never end in a guess: when no
// clear answer comes back the outcome is 'unknown', because the app may still book. Reading the rider's own list then
// says what happened.
import { withBase } from './base.ts';

export type Outcome = { kind: 'ok' } | { kind: 'signed-out' } | { kind: 'refused'; code: string } | { kind: 'unknown' };
export type Mine = { bookings: { classId: string; bikeNo: number }[]; waitlist: { classId: string }[] };

// A full class takes about 22 s when twenty people press at once (measured 2026-11-27), so the wait is well above that.
export const SEND_LIMIT_MS = 45_000;
const READ_LIMIT_MS = 15_000;

// Not AbortSignal.timeout: older phones lack it.
const within = (ms: number) => {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
};

async function post(path: string, body: unknown): Promise<Outcome> {
  try {
    const r = await fetch(withBase(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      signal: within(SEND_LIMIT_MS),
    });
    if (r.status === 200 || r.status === 201) return { kind: 'ok' };
    if (r.status === 401) return { kind: 'signed-out' };
    if (r.status >= 400 && r.status < 500) {
      const { code } = (await r.json().catch(() => ({}))) as { code?: unknown };
      return { kind: 'refused', code: typeof code === 'string' ? code : '' };
    }
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

export const bookBike = (classId: string, bikeNo: number) => post('/api/bookings', { classId, bikeNo });
export const joinWaitlist = (classId: string) => post('/api/waitlist', { classId });

/** The rider's own upcoming bookings and waiting list places. Only reads. Null when it cannot be read. */
export async function readMine(): Promise<Mine | 'signed-out' | null> {
  try {
    const r = await fetch(withBase('/api/bookings'), { credentials: 'same-origin', signal: within(READ_LIMIT_MS) });
    if (r.status === 401) return 'signed-out';
    if (r.status !== 200) return null;
    const body = (await r.json()) as Mine;
    return Array.isArray(body?.bookings) && Array.isArray(body?.waitlist) ? body : null;
  } catch {
    return null;
  }
}
