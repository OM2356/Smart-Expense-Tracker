// Usage: npm run reset-password -- someone@example.com
import { randomBytes } from 'node:crypto';
import { hashPassword } from './auth.js';
import { openDatabase } from './db.js';

const db = openDatabase(process.env.DB_PATH || 'data/expenses.db');
const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(process.argv[2] ?? '');
if (!user) {
  console.error('No account has that email. Usage: npm run reset-password -- someone@example.com');
  process.exit(1);
}
const password = randomBytes(12).toString('base64url');
db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
console.log(`Temporary password for ${user.email}: ${password}\nChange it in Settings after signing in.`);
