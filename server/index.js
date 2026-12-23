import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase } from './db.js';

const { env } = process;
const dbPath = path.resolve(env.DB_PATH || 'data/expenses.db');
mkdirSync(path.dirname(dbPath), { recursive: true });
const db = openDatabase(dbPath);

const port = Number(env.PORT) || 3000;
const host = env.HOST || '127.0.0.1';

const app = createApp(db, {
  allowSignups: env.ALLOW_SIGNUPS !== 'false',
  aiDailyLimit: Number(env.AI_DAILY_LIMIT || 10),
  secureCookies: env.NODE_ENV === 'production',
  trustProxy: Number(env.TRUST_PROXY || 0),
});

const server = app.listen(port, host, (error) => {
  if (error) {
    console.error(`Could not start: ${error.message}`);
    process.exit(1);
  }
  console.log(`Smart Expense Tracker is running at http://${host}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
