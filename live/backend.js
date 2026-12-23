/**
 * The backend for the claude.ai version. It answers the same requests as server/app.js, but runs in
 * the browser and keeps each person's data in their private part of the page's database:
 *
 *   profile      currency, categories and budgets
 *   m-2026-12    the transactions of one month
 *   ai-2026-12   the saved AI analysis of one month
 */
import { DEFAULT_CATEGORIES } from '../shared/categories.js';
import { today } from '../shared/dates.js';
import { SYSTEM_PROMPT, buildSnapshot, calculateInsights, forPrompt } from '../shared/insights.js';
import { budgetStatus, dashboard, report, toCsv, yearlyTotals } from '../shared/reports.js';
import { sampleData } from '../shared/sample.js';
import {
  CURRENCIES, HttpError, parseAmount, parseDate, parseId, parseMonth, parseRange, parseText, parseType,
} from '../shared/validate.js';

const LOAD_MS = 10_000;

const ANSWER_FORMAT = `Reply with only one JSON object in this form:
{"summary": "two or three sentences on the month overall",
 "observations": [{"tone": "good" | "warning" | "critical" | "info", "title": "at most eight words", "detail": "one or two sentences that quote the relevant figures"}],
 "suggestions": [{"title": "at most eight words, starting with a verb", "detail": "one or two sentences", "monthly_saving": number in the main currency unit, or 0 if it cannot be estimated}]}`;

function newProfile() {
  let id = 0;
  return {
    currency: 'USD',
    categories: Object.entries(DEFAULT_CATEGORIES).flatMap(([type, names]) => names.map((name) => ({ id: ++id, name, type }))),
    budgets: [],
  };
}

// claude.ai has already checked who the viewer is and keeps their data private. This only remembers
// whether they chose to open the tracker in this browser or signed out of it.
const SIGNED_IN = 'expense-tracker-signed-in';
let openHere = false;
function signedIn() {
  try { return localStorage.getItem(SIGNED_IN) === 'yes'; } catch { return openHere; }
}
function rememberSignIn(yes) {
  openHere = yes;
  try {
    if (yes) localStorage.setItem(SIGNED_IN, 'yes');
    else localStorage.removeItem(SIGNED_IN);
  } catch { /* Storage is blocked, so it lasts until the page is closed. */ }
}

// Based on the time, so newer transactions sort after older ones.
let lastId = 0;
const newId = () => (lastId = Math.max(lastId + 1, Date.now() * 1000 + Math.floor(Math.random() * 1000)));

export function createBackend(claude) {
  let collection;
  let loading;
  const docs = new Map();

  function explain(error) {
    if (error instanceof HttpError) return error;
    if (error?.code === 'invalid_argument') {
      return new HttpError(403, 'You can only view this page. Ask its owner for Contributor access to save your own data.');
    }
    if (error?.code === 'quota_exceeded') return new HttpError(507, 'Storage is full. Delete some data and try again.');
    if (error?.code === 'resource_exhausted') return new HttpError(429, 'Too many changes at once. Wait a moment and try again.');
    if (!error?.code) console.error(error);
    return new HttpError(503, 'Your data could not be reached. Check your connection and try again.');
  }

  async function connect() {
    const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
    const id = await user?.id();
    if (!db || !id) throw new HttpError(503, 'Open this page on claude.ai while signed in to use the tracker.');
    collection = db.collection(`data/users/${id}`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new HttpError(503, 'Your data is taking too long to load. Try again.')), LOAD_MS);
      collection.onSnapshot((snapshot) => {
        // An unconfirmed copy could look empty when it is not.
        if (snapshot.metadata.fromCache) return;
        docs.clear();
        for (const doc of snapshot.docs) docs.set(doc.id, doc.data());
        clearTimeout(timer);
        resolve();
      }, (error) => {
        clearTimeout(timer);
        loading = null;
        reject(explain(error));
      });
    });
  }
  const load = () => (loading ??= connect().catch((error) => { loading = null; throw error; }));

  // Changes run one at a time, each on the latest saved copy, so two open tabs do not undo each other.
  let queue = Promise.resolve();
  const inTurn = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  async function change(id, empty, edit) {
    const snapshot = await collection.doc(id).get();
    if (snapshot.metadata.fromCache) throw { code: 'unavailable' };
    const value = structuredClone(snapshot.data() ?? empty);
    const result = edit(value);
    await collection.doc(id).set(value);
    docs.set(id, value);
    return result;
  }
  async function remove(id) {
    await collection.doc(id).delete();
    docs.delete(id);
  }
  const changeProfile = (edit) => change('profile', newProfile(), edit);
  const changeMonth = (month, edit) => change(`m-${month}`, { transactions: [] }, edit);

  const profile = () => docs.get('profile') ?? newProfile();
  const allMonths = () => [...docs.keys()].filter((id) => id.startsWith('m-')).sort();
  const store = {
    categories: () => profile().categories.toSorted((a, b) => a.type.localeCompare(b.type) || a.id - b.id),
    budgets: () => [...profile().budgets],
    firstYear: () => Number((everything().at(-1)?.date ?? today()).slice(0, 4)),
    transactions(from, to) {
      const categories = new Map(profile().categories.map((c) => [c.id, c]));
      return allMonths().filter((id) => id >= `m-${from}` && id <= `m-${to}`)
        .flatMap((id) => docs.get(id).transactions)
        .map((t) => ({ ...t, category: categories.get(t.category_id)?.name, type: categories.get(t.category_id)?.type }))
        .filter((t) => t.type)
        .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    },
  };
  const everything = () => store.transactions('0000-00', '9999-99');

  const findCategory = (value) => {
    const id = parseId(value);
    const category = profile().categories.find((c) => c.id === id);
    if (!category) throw new HttpError(400, 'That category no longer exists.');
    return category;
  };
  const findTransaction = (value) => {
    const id = parseId(value);
    const found = everything().find((t) => t.id === id);
    if (!found) throw new HttpError(404, 'That transaction no longer exists.');
    return found;
  };
  const readTransaction = (body) => ({
    category_id: findCategory(body.category_id).id,
    amount_minor: parseAmount(body.amount),
    date: parseDate(body.date),
    description: parseText(body.description, 'description', { max: 120 }),
  });
  // Saving first and removing second means a dropped connection can never lose a transaction.
  async function saveTransaction(t, previousMonth) {
    const month = t.date.slice(0, 7);
    await changeMonth(month, (doc) => { doc.transactions = [...doc.transactions.filter((x) => x.id !== t.id), t]; });
    if (previousMonth && previousMonth !== month) await removeTransaction(t.id, previousMonth);
    return findTransaction(t.id);
  }
  const removeTransaction = (id, month) => changeMonth(month, (doc) => {
    doc.transactions = doc.transactions.filter((t) => t.id !== id);
  });

  function insights(month) {
    const snapshot = buildSnapshot(store, month);
    const saved = docs.get(`ai-${month}`);
    return {
      month,
      calculated: calculateInsights(snapshot, profile().currency),
      ai: saved ? { ...saved.result, createdAt: saved.created_at, outdated: saved.snapshot !== JSON.stringify(snapshot) } : null,
    };
  }

  async function analyse(snapshot, currency) {
    const sample = await claude.use('sample');
    if (!sample) throw new HttpError(503, 'Claude is not available in this view.');
    let answer;
    try {
      answer = await sample.json(
        `${SYSTEM_PROMPT}\n\n${ANSWER_FORMAT}\n\nThe data:\n${JSON.stringify(forPrompt(snapshot, currency))}`,
        { cache: false },
      );
    } catch (error) {
      throw new HttpError(502, {
        not_granted: 'Claude needs your permission to analyse your spending. Reload the page to be asked again.',
        rate_limited: 'You have reached a Claude usage limit. Try again later.',
        sampling_disabled: 'Claude is not available for your account here.',
        session_expired: 'Sign in to Claude again, then retry.',
      }[error?.code] ?? 'The AI analysis failed. Try again.');
    }
    return cleanAnswer(answer);
  }

  const routes = {
    'GET session': () => ({ signedIn: signedIn(), hosted: true }),
    'POST login': () => rememberSignIn(true),
    'POST logout': () => rememberSignIn(false),
    'GET setup': async () => ({
      hosted: true, account: (await (await claude.use('user')).me?.())?.name || 'Your Claude account', currency: profile().currency, currencies: CURRENCIES, hasTransactions: everything().length > 0,
      firstYear: store.firstYear(),
      categories: store.categories(),
    }),
    'PUT settings': async ({ body }) => {
      if (!CURRENCIES.includes(body.currency)) throw new HttpError(400, 'Choose a currency from the list.');
      await changeProfile((p) => { p.currency = body.currency; });
      // Saved analyses quote amounts in the old currency.
      for (const id of [...docs.keys()].filter((key) => key.startsWith('ai-'))) await remove(id);
      return { currency: body.currency };
    },
    'POST categories': ({ body }) => {
      const name = parseText(body.name, 'category name', { max: 40, required: true });
      const type = parseType(body.type);
      return changeProfile((p) => {
        if (p.categories.some((c) => c.type === type && c.name.toLowerCase() === name.toLowerCase())) {
          throw new HttpError(409, `You already have an ${type} category called ${name}.`);
        }
        const category = { id: newId(), name, type };
        p.categories.push(category);
        return category;
      });
    },
    'DELETE categories': async ({ id }) => {
      const category = findCategory(id);
      const count = everything().filter((t) => t.category_id === category.id).length;
      if (count) throw new HttpError(409, `${category.name} is used by ${count} transaction${count === 1 ? '' : 's'}. Move or delete those first.`);
      await changeProfile((p) => {
        p.categories = p.categories.filter((c) => c.id !== category.id);
        p.budgets = p.budgets.filter((b) => b.category_id !== category.id);
      });
    },
    'GET transactions': ({ query }) => store.transactions(parseMonth(query.month), query.month),
    'POST transactions': ({ body }) => saveTransaction({ id: newId(), ...readTransaction(body) }),
    'PUT transactions': ({ id, body }) => {
      const existing = findTransaction(id);
      return saveTransaction({ id: existing.id, ...readTransaction(body) }, existing.date.slice(0, 7));
    },
    'DELETE transactions': async ({ id }) => {
      const existing = findTransaction(id);
      await removeTransaction(existing.id, existing.date.slice(0, 7));
    },
    'GET budgets': ({ query }) => budgetStatus(store, parseMonth(query.month)),
    'PUT budgets': async ({ id, body }) => {
      const category = findCategory(id);
      if (category.type !== 'expense') throw new HttpError(400, 'Budgets are only for expense categories.');
      const month = parseMonth(body.month);
      const amount = parseAmount(body.amount, { allowZero: true });
      await changeProfile((p) => {
        p.budgets = p.budgets.filter((b) => b.category_id !== category.id || b.month !== month);
        p.budgets.push({ category_id: category.id, month, amount_minor: amount });
      });
      return budgetStatus(store, month);
    },
    'GET dashboard': ({ query }) => dashboard(store, parseMonth(query.month)),
    'GET reports': ({ query }) => report(store, ...parseRange(query)),
    'GET years': () => yearlyTotals(store),
    'GET export.csv': async ({ query }) => {
      const [from, to] = parseRange(query);
      const downloads = await claude.use('downloads');
      if (!downloads) throw new HttpError(503, 'Downloads are not available in this view.');
      const csv = `\uFEFF${toCsv(store.transactions(from, to).reverse())}`;
      try {
        await downloads.save({ filename: `transactions-${from}-to-${to}.csv`, data: new Blob([csv], { type: 'text/csv' }) });
      } catch {
        throw new HttpError(400, 'The file was not saved.');
      }
    },
    'GET insights': ({ query }) => insights(parseMonth(query.month)),
    'POST insights': async ({ body }) => {
      const month = parseMonth(body.month);
      const snapshot = buildSnapshot(store, month);
      if (!snapshot.income && !snapshot.expense) throw new HttpError(400, 'Add some transactions for this month first.');
      const result = await analyse(snapshot, profile().currency);
      await inTurn(() => change(`ai-${month}`, {}, (doc) => {
        Object.assign(doc, { snapshot: JSON.stringify(snapshot), result, created_at: new Date().toISOString() });
      }));
      return insights(month);
    },
    'POST sample': async () => {
      if (everything().length) throw new HttpError(409, 'Sample data can only be added to an empty tracker.');
      const sample = sampleData();
      const ids = await changeProfile((p) => {
        for (const c of newProfile().categories) {
          if (!p.categories.some((x) => x.type === c.type && x.name === c.name)) p.categories.push({ ...c, id: newId() });
        }
        const byName = new Map(p.categories.map((c) => [c.name, c.id]));
        p.budgets = sample.budgets.map(({ category, ...b }) => ({ ...b, category_id: byName.get(category) }));
        return byName;
      });
      const months = Map.groupBy(sample.transactions, (t) => t.date.slice(0, 7));
      for (const [month, list] of months) {
        await changeMonth(month, (doc) => {
          doc.transactions = list.map(({ category, ...t }) => ({ id: newId(), ...t, category_id: ids.get(category) }));
        });
      }
    },
    'DELETE data': async () => {
      for (const id of [...docs.keys()].filter((key) => key !== 'profile')) await remove(id);
      await changeProfile((p) => {
        const { categories, budgets } = newProfile();
        Object.assign(p, { categories, budgets });
      });
    },
  };

  return async function api(path, { method = 'GET', body = {} } = {}) {
    const [resource, search] = path.split('?');
    const [name, id] = resource.split('/');
    const route = routes[`${method} ${name}`];
    if (!route) throw new HttpError(404, 'Not found.');
    const request = { id, body, query: Object.fromEntries(new URLSearchParams(search)) };
    try {
      await load();
      // An analysis takes a while and only queues its final save, so it does not hold up other changes.
      const waits = method !== 'GET' && name !== 'insights';
      return (await (waits ? inTurn(() => route(request)) : route(request))) ?? null;
    } catch (error) {
      throw explain(error);
    }
  };
}

/** Claude's answer is not checked against a schema here, so keep only what the page can show. */
export function cleanAnswer(answer) {
  const items = (list) => (Array.isArray(list) ? list : [])
    .filter((x) => typeof x?.title === 'string' && typeof x?.detail === 'string').slice(0, 6);
  if (typeof answer?.summary !== 'string') throw new HttpError(502, 'Claude did not return a usable analysis. Try again.');
  return {
    summary: answer.summary,
    observations: items(answer.observations).map(({ tone, title, detail }) => ({
      tone: ['good', 'warning', 'critical', 'info'].includes(tone) ? tone : 'info', title, detail,
    })),
    suggestions: items(answer.suggestions).map(({ title, detail, monthly_saving: saving }) => ({
      title, detail, monthly_saving: Number.isFinite(saving) && saving > 0 ? saving : 0,
    })),
  };
}
