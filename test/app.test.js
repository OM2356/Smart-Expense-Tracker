import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.js';
import { addMonths, today } from '../shared/dates.js';
import { addSampleData, createUser, openDatabase, storeFor } from '../server/db.js';
import { analyseWithClaude } from '../server/insights.js';
import { buildSnapshot, calculateInsights } from '../shared/insights.js';
import { dashboard, toCsv } from '../shared/reports.js';

const RESULT = { summary: 'Fine.', observations: [], suggestions: [] };
let db;
let base;
let cookie;
let userId;
let analyseCalls;
const servers = [];

beforeEach(async () => {
  db = openDatabase(':memory:');
  analyseCalls = 0;
  cookie = '';
  const app = createApp(db, { aiDailyLimit: 2, maxAuthFailures: 5, analyse: async () => { analyseCalls++; return RESULT; } });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  await signUp('one@example.com');
  userId = db.prepare('SELECT id FROM users').get().id;
});
after(() => servers.forEach((s) => s.close()));

async function call(path, method = 'GET', body) {
  const response = await fetch(`${base}/${path}`, {
    method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body && JSON.stringify(body),
  });
  const [set] = response.headers.getSetCookie();
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}
const PASSWORD = 'correct horse battery';
const signUp = (email) => call('register', 'POST', { email, password: PASSWORD });
const id = (name) => db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
const add = (name, amount, date, description = '') => call('transactions', 'POST', { category_id: id(name), amount, date, description });

test('transactions can be added, edited and deleted', async () => {
  const created = await add('Groceries', '19.99', '2025-03-04', 'Shop');
  assert.equal(created.status, 201);
  assert.equal(created.body.amount_minor, 1999);
  assert.equal(created.body.type, 'expense');

  const edited = await call(`transactions/${created.body.id}`, 'PUT', { category_id: id('Salary'), amount: '20', date: '2025-03-05' });
  assert.equal(edited.body.type, 'income');
  assert.equal(edited.body.amount_minor, 2000);

  assert.equal((await call(`transactions/${created.body.id}`, 'DELETE')).status, 204);
  assert.deepEqual((await call('transactions?month=2025-03')).body, []);
  assert.equal((await call(`transactions/${created.body.id}`, 'DELETE')).status, 404);
});

test('invalid transactions are refused', async () => {
  for (const amount of ['0', '-5', '1.234', 'abc', '', '1e3']) {
    assert.equal((await add('Groceries', amount, '2025-03-04')).status, 400, `amount ${amount}`);
  }
  for (const date of ['2025-02-30', '2025-13-01', '04/03/2025', '2099-01-01']) {
    assert.equal((await add('Groceries', '5', date)).status, 400, `date ${date}`);
  }
  assert.equal((await call('transactions', 'POST', { category_id: 9999, amount: '5', date: '2025-03-04' })).status, 400);
});

test('a budget carries forward but does not change earlier months', async () => {
  const groceries = id('Groceries');
  const budgetIn = async (month) => (await call(`budgets?month=${month}`)).body.find((b) => b.id === groceries).budget;
  await call(`budgets/${groceries}`, 'PUT', { month: '2025-02', amount: '300' });
  await call(`budgets/${groceries}`, 'PUT', { month: '2025-04', amount: '0' });
  assert.equal(await budgetIn('2025-01'), 0);
  assert.equal(await budgetIn('2025-02'), 30000);
  assert.equal(await budgetIn('2025-03'), 30000);
  assert.equal(await budgetIn('2025-04'), 0);
  assert.equal((await call(`budgets/${id('Salary')}`, 'PUT', { month: '2025-02', amount: '1' })).status, 400);
});

test('a month in progress is compared with the same days of the month before', async () => {
  await add('Groceries', '10', '2025-02-05');
  await add('Groceries', '90', '2025-02-20');
  await add('Groceries', '30', '2025-03-04');
  const d = dashboard(storeFor(db, userId), '2025-03', '2025-03-10');
  assert.equal(d.totals.expense, 3000);
  assert.equal(d.previousTotals.expense, 1000);
  assert.equal(d.pace.current.length, 10);
  assert.equal(d.pace.previous.at(-1), 10000);
  assert.equal(dashboard(storeFor(db, userId), '2025-03', '2025-06-10').previousTotals.expense, 10000);
});

test('reports total each category and month, and refuse long ranges', async () => {
  await add('Salary', '1000', '2025-01-01');
  await add('Groceries', '40.50', '2025-01-31');
  await add('Groceries', '9.50', '2025-03-01');
  const { body } = await call('reports?from=2025-01&to=2025-03');
  assert.deepEqual(body.totals, { income: 100000, expense: 5000, net: 95000 });
  assert.equal(body.months.length, 3);
  assert.deepEqual(body.categories.find((c) => c.name === 'Groceries').byMonth, { '2025-01': 4050, '2025-03': 950 });
  assert.equal((await call('reports?from=2020-01&to=2025-03')).status, 400);
});

test('CSV cells are quoted and cannot run as formulas', () => {
  const csv = toCsv([{ date: '2025-01-01', type: 'expense', category: 'A, "B"', description: '=1+1', amount_minor: 5 }]);
  assert.match(csv, /2025-01-01,expense,"A, ""B""",'=1\+1,0\.05/);
});

test('calculated insights spot overspending, unusual changes and the projected total', async () => {
  for (const month of ['2025-01', '2025-02', '2025-03']) {
    await add('Dining out', '50', `${month}-05`);
    await add('Housing', '500', `${month}-25`);
  }
  await add('Dining out', '120', '2025-04-03');
  await call(`budgets/${id('Dining out')}`, 'PUT', { month: '2025-04', amount: '100' });
  const snapshot = buildSnapshot(storeFor(db, userId), '2025-04', '2025-04-10');
  assert.equal(snapshot.projectedExpense, 62000);
  const titles = calculateInsights(snapshot, 'USD').map((i) => i.title);
  assert.ok(titles.includes('Dining out is over budget'));
  assert.ok(titles.includes('Dining out is higher than usual'));
});

test('an AI analysis is saved and marked as outdated when the figures change', async () => {
  assert.equal((await call('insights', 'POST', { month: '2025-01' })).status, 400);
  await add('Groceries', '40', '2025-01-10');
  const first = (await call('insights', 'POST', { month: '2025-01' })).body.ai;
  assert.equal(first.summary, 'Fine.');
  assert.equal(first.outdated, false);
  await call('insights?month=2025-01');
  assert.equal(analyseCalls, 1);
  await add('Groceries', '5', '2025-01-11');
  assert.equal((await call('insights?month=2025-01')).body.ai.outdated, true);
});

test('Claude receives totals in main units and no descriptions', async () => {
  await add('Groceries', '40.50', '2025-01-10', 'PRIVATE NOTE');
  let request;
  const client = { beta: { messages: { parse: async (r) => { request = r; return { stop_reason: 'end_turn', parsed_output: RESULT }; } } } };
  assert.equal(await analyseWithClaude(buildSnapshot(storeFor(db, userId), '2025-01'), 'GBP', client), RESULT);
  const text = request.messages[0].content;
  assert.ok(!text.includes('PRIVATE'));
  assert.equal(JSON.parse(text).categories[0].spent, 40.5);

  client.beta.messages.parse = async () => ({ stop_reason: 'refusal', parsed_output: null });
  await assert.rejects(analyseWithClaude(buildSnapshot(storeFor(db, userId), '2025-01'), 'GBP', client), { status: 502 });
});

test('categories in use cannot be removed', async () => {
  await add('Health', '5', '2025-01-10');
  assert.equal((await call(`categories/${id('Health')}`, 'DELETE')).status, 409);
  assert.equal((await call(`categories/${id('Shopping')}`, 'DELETE')).status, 204);
  assert.equal((await call('categories', 'POST', { name: 'health', type: 'expense' })).status, 409);
});

test('sample data only fills an empty tracker, and can be cleared', async () => {
  assert.equal((await call('sample', 'POST')).status, 201);
  assert.equal((await call('sample', 'POST')).status, 409);
  const { latest, earliest } = db.prepare('SELECT MAX(date) AS latest, MIN(date) AS earliest FROM transactions').get();
  assert.ok(latest <= today());
  assert.equal(earliest.slice(0, 7), addMonths(today().slice(0, 7), -5));
  assert.equal((await call('data', 'DELETE')).status, 204);
  assert.equal((await call('setup')).body.hasTransactions, false);
});

test('sample data works on the first day of a year', () => {
  addSampleData(db, userId, '2025-01-01');
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n > 50);
});

test('every data route needs a signed-in user', async () => {
  cookie = '';
  for (const [path_, method] of [
    ['setup'], ['transactions?month=2025-01'], ['dashboard?month=2025-01'], ['budgets?month=2025-01'],
    ['reports?from=2025-01&to=2025-01'], ['export.csv?from=2025-01&to=2025-01'], ['insights?month=2025-01'],
    ['transactions', 'POST'], ['insights', 'POST'], ['sample', 'POST'], ['data', 'DELETE'], ['account', 'DELETE'], ['password', 'PUT'],
  ]) assert.equal((await call(path_, method)).status, 401, path_);
});

test('people cannot see or change each other\'s data', async () => {
  const groceries = id('Groceries');
  const mine = (await add('Groceries', '40', '2025-01-10', 'Mine')).body;
  await call(`budgets/${groceries}`, 'PUT', { month: '2025-01', amount: '100' });
  const myCookie = cookie;

  await signUp('two@example.com');
  assert.deepEqual((await call('transactions?month=2025-01')).body, []);
  assert.equal((await call('dashboard?month=2025-01')).body.totals.expense, 0);
  assert.deepEqual((await call('reports?from=2025-01&to=2025-01')).body.categories, []);
  assert.ok(!(await call('export.csv?from=2025-01&to=2025-01')).body.includes('Mine'));
  assert.deepEqual((await call('insights?month=2025-01')).body.calculated, []);
  assert.ok((await call('budgets?month=2025-01')).body.every((b) => b.budget === 0 && b.spent === 0));

  const edit = { category_id: groceries, amount: '1', date: '2025-01-10' };
  assert.equal((await call(`transactions/${mine.id}`, 'PUT', edit)).status, 404);
  assert.equal((await call(`transactions/${mine.id}`, 'DELETE')).status, 404);
  assert.equal((await call('transactions', 'POST', edit)).status, 400);
  assert.equal((await call(`budgets/${groceries}`, 'PUT', { month: '2025-01', amount: '1' })).status, 400);
  assert.equal((await call(`categories/${groceries}`, 'DELETE')).status, 400);
  await call('data', 'DELETE');
  assert.equal((await call('account', 'DELETE', { password: PASSWORD })).status, 204);

  cookie = myCookie;
  assert.equal((await call('transactions?month=2025-01')).body.length, 1);
});

test('sign in, sign out and password changes', async () => {
  const oldDevice = cookie;
  assert.equal((await call('login', 'POST', { email: 'ONE@example.com', password: PASSWORD })).status, 200);
  assert.equal((await call('password', 'PUT', { password: 'wrong', newPassword: 'another long one' })).status, 403);
  assert.equal((await call('password', 'PUT', { password: PASSWORD, newPassword: 'short' })).status, 400);
  assert.equal((await call('password', 'PUT', { password: PASSWORD, newPassword: 'another long one' })).status, 204);
  assert.equal((await call('setup')).status, 200);

  const active = cookie;
  await call('logout', 'POST');
  cookie = active;
  assert.equal((await call('setup')).status, 401);
  cookie = oldDevice;
  assert.equal((await call('setup')).status, 401);
  assert.equal((await call('login', 'POST', { email: 'one@example.com', password: PASSWORD })).status, 400);
});

test('repeated sign-in failures are blocked, and emails are unique', async () => {
  assert.equal((await signUp('One@Example.com')).status, 409);
  for (let i = 0; i < 4; i++) await call('login', 'POST', { email: 'one@example.com', password: 'nope' });
  assert.equal((await call('login', 'POST', { email: 'one@example.com', password: PASSWORD })).status, 429);
});

test('AI analyses have a daily limit', async () => {
  await add('Groceries', '40', '2025-01-10');
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await call('insights', 'POST', { month: '2025-01' })).status);
  assert.deepEqual(statuses, [200, 200, 429]);
  assert.equal(analyseCalls, 2);
});

test('data from before accounts existed goes to the first account', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'tracker-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, UNIQUE (type, name));
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES categories(id),
      amount_minor INTEGER NOT NULL, date TEXT NOT NULL, description TEXT NOT NULL);
    CREATE TABLE budgets (category_id INTEGER, month TEXT, amount_minor INTEGER);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE ai_insights (month TEXT PRIMARY KEY, snapshot TEXT, result TEXT, created_at TEXT);
    INSERT INTO categories VALUES (4, 'Pets', 'expense');
    INSERT INTO transactions VALUES (1, 4, 1234, '2025-01-02', 'Vet');
    INSERT INTO budgets VALUES (4, '2025-01', 5000);
    INSERT INTO settings VALUES ('currency', 'GBP');
  `);
  old.close();
  const upgraded = openDatabase(file);
  const first = createUser(upgraded, 'a@example.com', 'x:x');
  const second = createUser(upgraded, 'b@example.com', 'x:x');
  assert.equal(upgraded.prepare('SELECT currency FROM users WHERE id = ?').get(first).currency, 'GBP');
  assert.equal(dashboard(storeFor(upgraded, first), '2025-01', '2025-06-01').budgets[0].spent, 1234);
  assert.equal(dashboard(storeFor(upgraded, second), '2025-01', '2025-06-01').totals.expense, 0);
  upgraded.close();
});
