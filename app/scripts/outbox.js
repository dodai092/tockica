// What the outbox holds: counts, how long the oldest pending mail has waited, and the last errors. Read only.
//   npm run outbox
import { getPool, closePool } from '../server/db/pool.js';
import { outboxSummary } from '../server/outbox-sender.js';

const db = getPool();
if (!db) {
  console.error('No DATABASE_URL in app/.env');
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(await outboxSummary(db), null, 2));
  } finally {
    await closePool();
  }
}
