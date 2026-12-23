import path from 'node:path';
import express from 'express';
import { addAuth } from './auth.js';
import { addDefaultCategories, addSampleData, storeFor, transaction } from './db.js';
import { analyseWithClaude } from './insights.js';
import { today } from '../shared/dates.js';
import { buildSnapshot, calculateInsights } from '../shared/insights.js';
import { budgetStatus, dashboard, report, toCsv, yearlyTotals } from '../shared/reports.js';
import {
  CURRENCIES, HttpError, parseAmount, parseDate, parseId, parseMonth, parseRange, parseText, parseType,
} from '../shared/validate.js';

const SELECT_TRANSACTIONS = `
  SELECT t.id, t.date, t.description, t.amount_minor, t.category_id, c.name AS category, c.type
  FROM transactions t JOIN categories c ON c.id = t.category_id
  WHERE c.user_id = ?`;

export function createApp(db, {
  analyse = analyseWithClaude,
  allowSignups = true,
  aiDailyLimit = 10,
  secureCookies = false,
  maxAuthFailures = 20,
  trustProxy = 0,
} = {}) {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use(express.static(path.join(import.meta.dirname, '../public')));
  app.use('/api', express.json({ limit: '20kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    req.body ??= {};
    next();
  });
  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // Every route after this line needs a signed-in user, and only touches that user's rows.
  app.use('/api', addAuth(app, db, { allowSignups, secureCookies, maxAuthFailures }));

  const findCategory = (user, value) => {
    const category = db.prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?').get(parseId(value), user.id);
    if (!category) throw new HttpError(400, 'That category no longer exists.');
    return category;
  };
  const hasTransactions = (user) => Boolean(db.prepare(
    'SELECT 1 FROM transactions t JOIN categories c ON c.id = t.category_id WHERE c.user_id = ? LIMIT 1',
  ).get(user.id));

  // Settings and categories
  app.get('/api/setup', (req, res) => {
    res.json({
      email: req.user.email,
      currency: req.user.currency,
      currencies: CURRENCIES,
      hasTransactions: hasTransactions(req.user),
      firstYear: storeFor(db, req.user.id).firstYear(),
      categories: storeFor(db, req.user.id).categories(),
    });
  });

  app.put('/api/settings', (req, res) => {
    if (!CURRENCIES.includes(req.body.currency)) throw new HttpError(400, 'Choose a currency from the list.');
    db.prepare('UPDATE users SET currency = ? WHERE id = ?').run(req.body.currency, req.user.id);
    // Saved analyses quote amounts in the old currency.
    db.prepare('DELETE FROM ai_insights WHERE user_id = ?').run(req.user.id);
    res.json({ currency: req.body.currency });
  });

  app.post('/api/categories', (req, res) => {
    const name = parseText(req.body.name, 'category name', { max: 40, required: true });
    const type = parseType(req.body.type);
    if (db.prepare('SELECT 1 FROM categories WHERE user_id = ? AND type = ? AND name = ?').get(req.user.id, type, name)) {
      throw new HttpError(409, `You already have an ${type} category called ${name}.`);
    }
    const { lastInsertRowid } = db.prepare('INSERT INTO categories (user_id, name, type) VALUES (?, ?, ?)').run(req.user.id, name, type);
    res.status(201).json({ id: Number(lastInsertRowid), name, type });
  });

  app.delete('/api/categories/:id', (req, res) => {
    const category = findCategory(req.user, req.params.id);
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM transactions WHERE category_id = ?').get(category.id);
    if (count) {
      throw new HttpError(409, `${category.name} is used by ${count} transaction${count === 1 ? '' : 's'}. Move or delete those first.`);
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(category.id);
    res.status(204).end();
  });

  // Transactions
  const readTransaction = ({ user, body }) => [
    findCategory(user, body.category_id).id,
    parseAmount(body.amount),
    parseDate(body.date),
    parseText(body.description, 'description', { max: 120 }),
  ];
  const getTransaction = (user, id) => {
    const row = db.prepare(`${SELECT_TRANSACTIONS} AND t.id = ?`).get(user.id, id);
    if (!row) throw new HttpError(404, 'That transaction no longer exists.');
    return row;
  };

  app.get('/api/transactions', (req, res) => {
    const month = parseMonth(req.query.month);
    res.json(storeFor(db, req.user.id).transactions(month, month));
  });

  app.post('/api/transactions', (req, res) => {
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO transactions (category_id, amount_minor, date, description) VALUES (?, ?, ?, ?)',
    ).run(...readTransaction(req));
    res.status(201).json(getTransaction(req.user, Number(lastInsertRowid)));
  });

  app.put('/api/transactions/:id', (req, res) => {
    const { id } = getTransaction(req.user, parseId(req.params.id));
    db.prepare('UPDATE transactions SET category_id = ?, amount_minor = ?, date = ?, description = ? WHERE id = ?')
      .run(...readTransaction(req), id);
    res.json(getTransaction(req.user, id));
  });

  app.delete('/api/transactions/:id', (req, res) => {
    const { id } = getTransaction(req.user, parseId(req.params.id));
    db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
    res.status(204).end();
  });

  // Budgets
  app.get('/api/budgets', (req, res) => res.json(budgetStatus(storeFor(db, req.user.id), parseMonth(req.query.month))));

  app.put('/api/budgets/:categoryId', (req, res) => {
    const category = findCategory(req.user, req.params.categoryId);
    if (category.type !== 'expense') throw new HttpError(400, 'Budgets are only for expense categories.');
    const month = parseMonth(req.body.month);
    const amount = parseAmount(req.body.amount, { allowZero: true });
    db.prepare('INSERT OR REPLACE INTO budgets (category_id, month, amount_minor) VALUES (?, ?, ?)')
      .run(category.id, month, amount);
    res.json(budgetStatus(storeFor(db, req.user.id), month));
  });

  // Dashboard and reports
  app.get('/api/dashboard', (req, res) => res.json(dashboard(storeFor(db, req.user.id), parseMonth(req.query.month))));

  app.get('/api/reports', (req, res) => res.json(report(storeFor(db, req.user.id), ...parseRange(req.query))));

  app.get('/api/years', (req, res) => res.json(yearlyTotals(storeFor(db, req.user.id))));

  app.get('/api/export.csv', (req, res) => {
    const [from, to] = parseRange(req.query);
    const rows = storeFor(db, req.user.id).transactions(from, to).reverse();
    res.attachment(`transactions-${from}-to-${to}.csv`).type('text/csv').send(`\uFEFF${toCsv(rows)}`);
  });

  // Insights
  const insightsFor = (user, month) => {
    const snapshot = buildSnapshot(storeFor(db, user.id), month);
    const saved = db.prepare('SELECT * FROM ai_insights WHERE user_id = ? AND month = ?').get(user.id, month);
    return {
      month,
      calculated: calculateInsights(snapshot, user.currency),
      ai: saved ? {
        ...JSON.parse(saved.result),
        createdAt: saved.created_at,
        outdated: saved.snapshot !== JSON.stringify(snapshot),
      } : null,
    };
  };

  // Each analysis costs the site owner money, so users have a daily allowance.
  const countAnalysis = (user) => {
    const day = today();
    const used = db.prepare('SELECT count FROM ai_usage WHERE user_id = ? AND day = ?').get(user.id, day)?.count ?? 0;
    if (used >= aiDailyLimit) {
      throw new HttpError(429, `You have used all ${aiDailyLimit} AI analyses for today. Try again tomorrow.`);
    }
    db.prepare('INSERT INTO ai_usage VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1').run(user.id, day);
    return () => db.prepare('UPDATE ai_usage SET count = count - 1 WHERE user_id = ? AND day = ?').run(user.id, day);
  };

  app.get('/api/insights', (req, res) => res.json(insightsFor(req.user, parseMonth(req.query.month))));

  app.post('/api/insights', async (req, res) => {
    const month = parseMonth(req.body.month);
    const snapshot = buildSnapshot(storeFor(db, req.user.id), month);
    if (!snapshot.income && !snapshot.expense) {
      throw new HttpError(400, 'Add some transactions for this month first.');
    }
    const refund = countAnalysis(req.user);
    let result;
    try {
      result = await analyse(snapshot, req.user.currency);
    } catch (error) {
      if (error.status === 503) refund();
      throw error;
    }
    // Saved so that revisiting the page does not call, or pay for, the API again.
    db.prepare('INSERT OR REPLACE INTO ai_insights VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, month, JSON.stringify(snapshot), JSON.stringify(result), new Date().toISOString());
    res.json(insightsFor(req.user, month));
  });

  // Sample data and reset
  app.post('/api/sample', (req, res) => {
    if (hasTransactions(req.user)) throw new HttpError(409, 'Sample data can only be added to an empty tracker.');
    addSampleData(db, req.user.id);
    res.status(201).end();
  });

  app.delete('/api/data', (req, res) => {
    transaction(db, () => {
      // Transactions and budgets are removed along with their categories.
      db.prepare('DELETE FROM categories WHERE user_id = ?').run(req.user.id);
      db.prepare('DELETE FROM ai_insights WHERE user_id = ?').run(req.user.id);
      addDefaultCategories(db, req.user.id);
    });
    res.status(204).end();
  });

  app.use('/api', () => {
    throw new HttpError(404, 'Not found.');
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status ?? 500;
    if (status === 500) console.error(error);
    res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : error.message });
  });
  return app;
}
