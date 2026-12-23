/**
 * The calculations behind every page. They read from a `store`, so the website (SQLite) and the
 * claude.ai version share them. A store has transactions(fromMonth, toMonth), budgets(), categories() and firstYear().
 */
import { addMonths, daysInMonth, monthRange, today } from './dates.js';

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

/**
 * The part of a month that comparisons should cover. A month still in progress is
 * compared with the same days of earlier months, so it never looks artificially low.
 */
export function periodFor(month, now = today()) {
  const inProgress = month === now.slice(0, 7);
  return { inProgress, throughDay: inProgress ? Number(now.slice(8)) : 31 };
}

/** Totals per category for one month, optionally only up to a given day. */
export function categoryTotals(store, month, throughDay = 31) {
  const totals = new Map();
  for (const t of store.transactions(month, month)) {
    if (Number(t.date.slice(8)) > throughDay) continue;
    const row = totals.get(t.category_id) ?? { id: t.category_id, name: t.category, type: t.type, total: 0, count: 0 };
    row.total += t.amount_minor;
    row.count++;
    totals.set(row.id, row);
  }
  return [...totals.values()].sort((a, b) => b.total - a.total || a.id - b.id);
}

export function totalsOf(rows) {
  const income = sum(rows.filter((r) => r.type === 'income'), 'total');
  const expense = sum(rows.filter((r) => r.type === 'expense'), 'total');
  return { income, expense, net: income - expense };
}

const monthlyTotals = (store, from, to) => monthRange(from, to)
  .map((month) => ({ month, ...totalsOf(categoryTotals(store, month)) }));

/** Running total of spending for each day of a month, up to `lastDay`. */
function cumulativeSpending(store, month, lastDay) {
  const byDay = Array(31).fill(0);
  for (const t of store.transactions(month, month)) {
    if (t.type === 'expense') byDay[Number(t.date.slice(8)) - 1] += t.amount_minor;
  }
  let running = 0;
  return byDay.slice(0, lastDay).map((amount) => (running += amount));
}

export function budgetStatus(store, month) {
  const spent = new Map(categoryTotals(store, month).map((r) => [r.id, r.total]));
  const budget = new Map();
  // Later months replace earlier ones.
  for (const b of store.budgets().sort((x, y) => x.month.localeCompare(y.month))) {
    if (b.month <= month) budget.set(b.category_id, b.amount_minor);
  }
  return store.categories().filter((c) => c.type === 'expense').sort((a, b) => a.id - b.id)
    .map(({ id, name }) => ({ id, name, budget: budget.get(id) ?? 0, spent: spent.get(id) ?? 0 }));
}

export function dashboard(store, month, now = today()) {
  const { inProgress, throughDay } = periodFor(month, now);
  const previousMonth = addMonths(month, -1);
  const current = categoryTotals(store, month);
  const previous = categoryTotals(store, previousMonth, throughDay);
  const previousById = new Map(previous.map((r) => [r.id, r.total]));
  return {
    month,
    previousMonth,
    inProgress,
    throughDay: Math.min(throughDay, daysInMonth(previousMonth)),
    totals: totalsOf(current),
    previousTotals: totalsOf(previous),
    hasPrevious: previous.length > 0,
    trend: monthlyTotals(store, addMonths(month, -5), month),
    pace: {
      current: cumulativeSpending(store, month, inProgress ? throughDay : daysInMonth(month)),
      previous: cumulativeSpending(store, previousMonth, daysInMonth(previousMonth)),
    },
    categories: current
      .filter((r) => r.type === 'expense')
      .map((r) => ({ ...r, previous: previousById.get(r.id) ?? 0 })),
    budgets: budgetStatus(store, month).filter((b) => b.budget > 0),
  };
}

export function report(store, from, to) {
  const months = monthlyTotals(store, from, to);
  const categories = new Map();
  for (const month of monthRange(from, to)) {
    for (const { id, name, type, total } of categoryTotals(store, month)) {
      if (!categories.has(id)) categories.set(id, { id, name, type, total: 0, byMonth: {} });
      const category = categories.get(id);
      category.total += total;
      category.byMonth[month] = total;
    }
  }
  return {
    from,
    to,
    months,
    totals: { income: sum(months, 'income'), expense: sum(months, 'expense'), net: sum(months, 'net') },
    categories: [...categories.values()].sort((a, b) => b.total - a.total),
  };
}

/** Income and expenses for every year from the first transaction to now. */
export function yearlyTotals(store, now = today()) {
  const thisYear = Number(now.slice(0, 4));
  const years = new Map();
  for (let year = store.firstYear(); year <= thisYear; year++) years.set(year, { year, income: 0, expense: 0, count: 0 });
  for (const t of store.transactions(`${store.firstYear()}-01`, now.slice(0, 7))) {
    const row = years.get(Number(t.date.slice(0, 4)));
    row[t.type] += t.amount_minor;
    row.count++;
  }
  const rows = [...years.values()].map((y) => ({ ...y, net: y.income - y.expense, inProgress: y.year === thisYear }));
  return { years: rows, totals: { income: sum(rows, 'income'), expense: sum(rows, 'expense'), net: sum(rows, 'net') } };
}

export function toCsv(rows) {
  const cell = (value) => {
    let text = String(value);
    // Stops spreadsheet programs from running a description as a formula.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = rows.map((r) => [
    r.date, r.type, cell(r.category), cell(r.description), (r.amount_minor / 100).toFixed(2),
  ].join(','));
  return ['Date,Type,Category,Description,Amount', ...lines].join('\r\n') + '\r\n';
}
