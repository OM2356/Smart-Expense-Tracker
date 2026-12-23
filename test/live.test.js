// Runs the same steps through the website's API and the claude.ai backend, and expects the same answers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanAnswer, createBackend } from '../live/backend.js';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';
import { addMonths, today } from '../shared/dates.js';

const RESULT = { summary: 'Fine.', observations: [], suggestions: [] };

/** A small stand-in for the claude.ai page database. */
function fakeClaude({ readOnly = false } = {}) {
  const saved = new Map();
  let listener;
  const seen = { prompts: [], files: [] };
  const snap = (id) => ({ id, exists: saved.has(id), data: () => saved.get(id), metadata: { fromCache: false } });
  const announce = () => listener?.({ docs: [...saved.keys()].map(snap), metadata: { fromCache: false } });
  const write = (work) => async () => {
    if (readOnly) throw { code: 'invalid_argument' };
    work();
    announce();
  };
  const doc = (id) => ({
    get: async () => snap(id),
    set: (value) => write(() => saved.set(id, structuredClone(value)))(),
    delete: write(() => saved.delete(id)),
  });
  const sample = { json: async (prompt) => { seen.prompts.push(prompt); return RESULT; } };
  const parts = {
    db: { collection: () => ({ doc, onSnapshot(next) { listener = next; setTimeout(announce); } }) },
    user: { id: async () => 'u_1' },
    sample,
    downloads: { save: async (file) => seen.files.push(file) },
  };
  return { use: async (name) => parts[name] ?? null, seen };
}

async function openWebsite(t) {
  const server = createApp(openDatabase(':memory:'), { analyse: async () => RESULT }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  let cookie = '';
  const api = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
      method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body && JSON.stringify(body),
    });
    cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    return data;
  };
  await api('register', { method: 'POST', body: { email: 'a@example.com', password: 'a long password' } });
  return api;
}

// IDs and times are created separately on each side, so they are left out of the comparison.
const comparable = (value) => JSON.parse(JSON.stringify(value, (key, v) => (['id', 'category_id', 'createdAt', 'email', 'account', 'hosted'].includes(key) ? undefined : v)));

test('the claude.ai version gives the same answers as the website', async (t) => {
  const sides = [await openWebsite(t), createBackend(fakeClaude())];
  const both = async (step) => {
    const [a, b] = await Promise.all(sides.map(async (api) => {
      try { return comparable(await step(api)); } catch (error) { return { refused: error.status, message: error.message }; }
    }));
    assert.deepEqual(b, a, step.toString());
    return a;
  };
  const month = today().slice(0, 7);
  const last = addMonths(month, -1);
  const category = async (api, name) => (await api('setup')).categories.find((c) => c.name === name).id;
  const add = (name, amount, date, description) => async (api) => api('transactions', {
    method: 'POST', body: { category_id: await category(api, name), amount, date, description },
  });
  const pages = async () => {
    await both((api) => api('setup'));
    await both((api) => api('years'));
    for (const m of [month, last]) {
      for (const page of ['transactions', 'dashboard', 'budgets', 'insights']) await both((api) => api(`${page}?month=${m}`));
    }
    await both((api) => api(`reports?from=${addMonths(month, -11)}&to=${month}`));
  };

  await pages();
  assert.equal((await both((api) => api('sample', { method: 'POST' })))?.refused, undefined);
  await pages();
  assert.equal((await both((api) => api('sample', { method: 'POST' }))).refused, 409);

  await both(add('Health', '12.34', `${last}-15`, 'Pharmacy'));
  await both(add('Salary', '100', `${last}-15`, ''));
  for (const amount of ['0', '-1', '1.234', 'x']) assert.equal((await both(add('Health', amount, `${last}-15`))).refused, 400);
  assert.equal((await both(add('Health', '5', '2025-02-30'))).refused, 400);
  assert.equal((await both(add('Health', '5', '2099-01-01'))).refused, 400);

  const pharmacy = async (api, m) => (await api(`transactions?month=${m}`)).find((x) => x.description === 'Pharmacy').id;
  // Moves it to another month and another category.
  await both(async (api) => api(`transactions/${await pharmacy(api, last)}`, {
    method: 'PUT', body: { category_id: await category(api, 'Other'), amount: '20', date: `${month}-01`, description: 'Pharmacy' },
  }));
  await pages();
  await both(async (api) => api(`transactions/${await pharmacy(api, month)}`, { method: 'DELETE' }));
  assert.equal((await both((api) => api('transactions/999999999', { method: 'DELETE' }))).refused, 404);

  await both(async (api) => api(`budgets/${await category(api, 'Health')}`, { method: 'PUT', body: { month, amount: '10' } }));
  await both(async (api) => api(`budgets/${await category(api, 'Groceries')}`, { method: 'PUT', body: { month, amount: '0' } }));
  assert.equal((await both(async (api) => api(`budgets/${await category(api, 'Salary')}`, { method: 'PUT', body: { month, amount: '1' } }))).refused, 400);
  await both((api) => api('categories', { method: 'POST', body: { name: 'Pets', type: 'expense' } }));
  assert.equal((await both((api) => api('categories', { method: 'POST', body: { name: 'pets', type: 'expense' } }))).refused, 409);
  assert.equal((await both(async (api) => api(`categories/${await category(api, 'Groceries')}`, { method: 'DELETE' }))).refused, 409);
  await both(async (api) => api(`categories/${await category(api, 'Pets')}`, { method: 'DELETE' }));
  await pages();

  assert.equal((await both((api) => api('insights', { method: 'POST', body: { month } }))).ai.outdated, false);
  await both(add('Other', '3', `${month}-01`));
  assert.equal((await both((api) => api(`insights?month=${month}`))).ai.outdated, true);
  await both(add('Other', '7', '2015-06-01'));
  assert.equal((await both((api) => api('setup'))).firstYear, 2015);
  const { years, totals } = await both((api) => api('years'));
  assert.deepEqual(years[0], { year: 2015, income: 0, expense: 700, count: 1, net: -700, inProgress: false });
  assert.equal(years.length, Number(month.slice(0, 4)) - 2014);
  assert.equal(totals.net, years.reduce((total, y) => total + y.net, 0));
  await both((api) => api('settings', { method: 'PUT', body: { currency: 'INR' } }));
  assert.equal((await both((api) => api(`insights?month=${month}`))).ai, null);

  await both((api) => api('data', { method: 'DELETE' }));
  await pages();
});

test('the claude.ai version exports a CSV and sends Claude no descriptions', async () => {
  const claude = fakeClaude();
  const api = createBackend(claude);
  const [groceries] = (await api('setup')).categories.filter((c) => c.name === 'Groceries');
  await api('transactions', { method: 'POST', body: { category_id: groceries.id, amount: '4.5', date: '2025-01-02', description: 'PRIVATE' } });
  await api('export.csv?from=2025-01&to=2025-01');
  assert.match(await claude.seen.files[0].data.text(), /2025-01-02,expense,Groceries,PRIVATE,4\.50/);
  await api('insights', { method: 'POST', body: { month: '2025-01' } });
  assert.ok(claude.seen.prompts[0].includes('"spent":4.5') && !claude.seen.prompts[0].includes('PRIVATE'));
});

test('the claude.ai version explains what is wrong', async () => {
  await assert.rejects(createBackend({ use: async () => null })('setup'), /signed in/);
  await assert.rejects(createBackend(fakeClaude({ readOnly: true }))('sample', { method: 'POST' }), /only view/);
  assert.throws(() => cleanAnswer({}), /usable/);
  assert.equal(cleanAnswer({ summary: 's', observations: [{ tone: 'odd', title: 'a', detail: 'b' }, 4] }).observations[0].tone, 'info');
});

test('signing out of the claude.ai version returns to the sign-in page and keeps the data', async () => {
  const api = createBackend(fakeClaude());
  assert.equal((await api('session')).signedIn, false);
  await api('login', { method: 'POST' });
  assert.equal((await api('session')).signedIn, true);
  await api('sample', { method: 'POST' });
  await api('logout', { method: 'POST' });
  assert.equal((await api('session')).signedIn, false);
  assert.equal((await api('setup')).hasTransactions, true);
});
