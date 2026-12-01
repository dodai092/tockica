// One entry point for every /api route. Handlers stay thin and hold no booking rules (those live in prototype/src).
// Every route goes through the guard: a path nobody registered is a 404. Open routes never look at the session,
// so the public feed and the login itself never slide it.
import { createGuardedRouter, STAFF_ROLES } from './guard.js';
import { getPool } from './db/pool.js';
import { createSupabaseAuth } from './auth.js';
import { getCustomerSession } from './session.js';
import { getStaffSession } from './staff-session.js';
import { staffLoginHandler, staffLogoutHandler, staffMeHandler } from './staff-routes.js';
import { staffPasswordLinkHandler, staffPasswordHandler } from './staff-password-routes.js';
import { staffAccessHandler, staffAccessEditHandler, staffAccessLinkHandler } from './staff-access-routes.js';
import { bookingsHandler, cancelHandler, waitlistJoinHandler, waitlistLeaveHandler } from './booking-routes.js';
import { checkinListHandler, rosterHandler, statusHandler, trainerClassesHandler, trainerRosterHandler } from './checkin-routes.js';
import { creditLookupHandler, creditAddHandler, passGrantHandler, creditLogHandler } from './credit-admin-routes.js';
import { orderHandler, orderStatusHandler, stripeWebhookHandler } from './purchase-routes.js';
import { handleHealth } from './health.js';
import { scheduleHandler } from './public.js';
import { signupLinkHandler, signupHandler, passwordLinkHandler, passwordResetHandler, loginHandler, logoutHandler, meHandler } from './auth-routes.js';

const envAuth = (env) => (env.SUPABASE_URL && env.SUPABASE_ANON_KEY ? createSupabaseAuth({ url: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY }) : null);

// siteUrl: where the mailed staff link comes back to. Netlify sets URL to the site's main address.
export function createRoute({ pool = getPool, auth = envAuth(process.env), now, siteUrl = process.env.URL, env = process.env, fetchFn = fetch } = {}) {
  const clock = now ?? (() => new Date());
  const getSession = async (req, route) => {
    const db = route.area === 'open' ? null : pool(process.env);
    if (!db) return null;
    // Customers and staff are separate accounts with separate cookies: a route only ever reads its own kind.
    return route.area === 'staff' ? getStaffSession(db, req, clock()) : getCustomerSession(db, req, clock());
  };
  const r = createGuardedRouter({ getSession });
  const unavailable = () => Response.json({ error: 'Not available right now' }, { status: 503 });
  // The guard hands a handler (req, session). `use` opens the database, and the login helper, for the handler it builds.
  const use = (build, { needsAuth = false } = {}) => (req, session) => {
    const db = pool(process.env);
    if (!db || (needsAuth && !auth)) return unavailable();
    return build({ db, auth, now: clock, siteUrl, env, fetchFn })(req, session);
  };

  r.open('/api/health', (req) => handleHealth(req, process.env, pool));
  r.open('/api/schedule.json', use(({ db, now: n }) => scheduleHandler({ db, now: n })));
  r.open('/api/signup/link', use(signupLinkHandler, { needsAuth: true }));
  r.open('/api/signup', use(signupHandler, { needsAuth: true }));
  r.open('/api/password/link', use(passwordLinkHandler, { needsAuth: true }));
  r.open('/api/password/reset', use(passwordResetHandler, { needsAuth: true }));
  r.open('/api/login', use(loginHandler, { needsAuth: true }));
  r.open('/api/staff-login', use(staffLoginHandler, { needsAuth: true }));
  r.open('/api/staff-password/link', use(staffPasswordLinkHandler, { needsAuth: true }));
  r.open('/api/staff-password', use(staffPasswordHandler, { needsAuth: true }));
  r.staff('/api/osoblje/odjava', STAFF_ROLES, use(staffLogoutHandler));
  r.staff('/api/osoblje/ja', STAFF_ROLES, use(staffMeHandler));
  r.staff('/api/osoblje/prijava/treninzi', ['reception', 'owner'], use(checkinListHandler));
  r.staff('/api/osoblje/prijava/trening', ['reception', 'owner'], use(rosterHandler));
  r.staff('/api/osoblje/prijava/status', ['reception', 'owner'], use(statusHandler));
  r.staff('/api/osoblje/moji-treninzi', ['instructor', 'owner'], use(trainerClassesHandler));
  r.staff('/api/osoblje/moji-treninzi/trening', ['instructor', 'owner'], use(trainerRosterHandler));
  r.staff('/api/osoblje/pristup', ['owner'], use(staffAccessHandler));
  r.staff('/api/osoblje/pristup/izmjena', ['owner'], use(staffAccessEditHandler));
  r.staff('/api/osoblje/pristup/link', ['owner'], use(staffAccessLinkHandler, { needsAuth: true }));
  r.staff('/api/osoblje/krediti', ['owner'], use(creditLookupHandler));
  r.staff('/api/osoblje/krediti/dodaj', ['owner'], use(creditAddHandler));
  r.staff('/api/osoblje/krediti/propusnica', ['owner'], use(passGrantHandler));
  r.staff('/api/osoblje/krediti/zapisnik', ['owner'], use(creditLogHandler));
  r.customer('/api/logout', use(logoutHandler));
  r.customer('/api/me', use(meHandler));
  r.customer('/api/bookings', use(bookingsHandler));
  r.customer('/api/bookings/cancel', use(cancelHandler));
  r.customer('/api/waitlist', use(waitlistJoinHandler));
  r.customer('/api/waitlist/leave', use(waitlistLeaveHandler));
  r.customer('/api/orders', use(orderHandler));
  r.customer('/api/orders/status', use(orderStatusHandler));
  r.open('/api/stripe/webhook', use(stripeWebhookHandler));
  return (req) => r.handle(req);
}

export const route = createRoute();
