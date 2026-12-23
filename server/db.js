import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_CATEGORIES } from '../shared/categories.js';
import { today } from '../shared/dates.js';
import { sampleData } from '../shared/sample.js';

// Transactions and budgets belong to whoever owns their category.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    currency      TEXT NOT NULL DEFAULT 'USD',
    created_at    TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  -- user_id is only empty for data from before accounts existed. The first account takes it over.
  CREATE TABLE IF NOT EXISTS categories (
    id      INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    name    TEXT NOT NULL COLLATE NOCASE,
    type    TEXT NOT NULL CHECK (type IN ('income', 'expense')),
    UNIQUE (user_id, type, name)
  );
  -- A transaction is income or expense according to its category.
  CREATE TABLE IF NOT EXISTS transactions (
    id           INTEGER PRIMARY KEY,
    category_id  INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    date         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS transactions_category_date ON transactions(category_id, date);
  -- A budget applies from its month until a later row replaces it. Zero means "no budget".
  CREATE TABLE IF NOT EXISTS budgets (
    category_id  INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    month        TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
    PRIMARY KEY (category_id, month)
  );
  CREATE TABLE IF NOT EXISTS ai_insights (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month      TEXT NOT NULL,
    snapshot   TEXT NOT NULL,
    result     TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, month)
  );
  CREATE TABLE IF NOT EXISTS ai_usage (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    count   INTEGER NOT NULL,
    PRIMARY KEY (user_id, day)
  );
`;

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF;');
  const columns = db.prepare('PRAGMA table_info(categories)').all().map((c) => c.name);
  if (columns.length && !columns.includes('user_id')) upgradeSingleUserDatabase(db);
  db.exec(SCHEMA);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

/** Converts a database made before the app had accounts, keeping all of its data. */
function upgradeSingleUserDatabase(db) {
  transaction(db, () => {
    db.exec(`
      CREATE TABLE old_categories AS SELECT * FROM categories;
      CREATE TABLE old_transactions AS SELECT * FROM transactions;
      CREATE TABLE old_budgets AS SELECT * FROM budgets;
      DROP TABLE ai_insights; DROP TABLE budgets; DROP TABLE transactions; DROP TABLE categories;
    `);
    db.exec(SCHEMA);
    db.exec(`
      INSERT INTO categories (id, name, type) SELECT id, name, type FROM old_categories;
      INSERT INTO transactions (id, category_id, amount_minor, date, description)
        SELECT id, category_id, amount_minor, date, description FROM old_transactions;
      INSERT INTO budgets (category_id, month, amount_minor) SELECT category_id, month, amount_minor FROM old_budgets;
      DROP TABLE old_budgets; DROP TABLE old_transactions; DROP TABLE old_categories;
    `);
  });
}

export function createUser(db, email, passwordHash) {
  return transaction(db, () => {
    const id = Number(db.prepare('INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)')
      .run(email, passwordHash, new Date().toISOString()).lastInsertRowid);
    const claimed = db.prepare('UPDATE categories SET user_id = ? WHERE user_id IS NULL').run(id).changes;
    if (!claimed) {
      addDefaultCategories(db, id);
      return id;
    }
    const { value } = db.prepare("SELECT value FROM settings WHERE key = 'currency'").get();
    db.prepare('UPDATE users SET currency = ? WHERE id = ?').run(value, id);
    return id;
  });
}

export function addDefaultCategories(db, userId) {
  const insert = db.prepare('INSERT OR IGNORE INTO categories (user_id, name, type) VALUES (?, ?, ?)');
  for (const [type, names] of Object.entries(DEFAULT_CATEGORIES)) {
    for (const name of names) insert.run(userId, name, type);
  }
}

export function transaction(db, work) {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** One user's data, in the form the shared calculations read. */
export function storeFor(db, userId) {
  return {
    categories: () => db.prepare('SELECT id, name, type FROM categories WHERE user_id = ? ORDER BY type, id').all(userId),
    budgets: () => db.prepare(`
      SELECT b.category_id, b.month, b.amount_minor FROM budgets b JOIN categories c ON c.id = b.category_id WHERE c.user_id = ?
    `).all(userId),
    firstYear: () => Number((db.prepare(`
      SELECT MIN(t.date) AS date FROM transactions t JOIN categories c ON c.id = t.category_id WHERE c.user_id = ?
    `).get(userId).date ?? today()).slice(0, 4)),
    transactions: (from, to) => db.prepare(`
      SELECT t.id, t.date, t.description, t.amount_minor, t.category_id, c.name AS category, c.type
      FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE c.user_id = ? AND t.date BETWEEN ? AND ? ORDER BY t.date DESC, t.id DESC
    `).all(userId, `${from}-01`, `${to}-31`),
  };
}

export function addSampleData(db, userId, now) {
  addDefaultCategories(db, userId);
  const ids = new Map(storeFor(db, userId).categories().map((c) => [c.name, c.id]));
  const insert = db.prepare('INSERT INTO transactions (category_id, amount_minor, date, description) VALUES (?, ?, ?, ?)');
  const setBudget = db.prepare('INSERT OR REPLACE INTO budgets VALUES (?, ?, ?)');
  const sample = sampleData(now);
  transaction(db, () => {
    for (const t of sample.transactions) insert.run(ids.get(t.category), t.amount_minor, t.date, t.description);
    for (const b of sample.budgets) setBudget.run(ids.get(b.category), b.month, b.amount_minor);
  });
}
