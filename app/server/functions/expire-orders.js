// Netlify scheduled function: an order nobody paid in time stops counting. Money that arrives later is still granted.
import { getPool } from '../db/pool.js';
import { expireOrders } from '../orders.js';

export default async () => {
  const db = getPool();
  if (!db) return new Response('No database', { status: 503 });
  return Response.json({ expired: await expireOrders(db, new Date()) });
};

export const config = { schedule: '*/15 * * * *' };
