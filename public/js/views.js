import { columnChart, legend, lineChart, rankedBars } from './charts.js';
import { state } from './state.js';
import { editTransaction } from './transactions.js';
import {
  addMonths, api, confirmDialog, currencySymbol, h, money, monthLabel, onSubmit, setCurrency, shortMonthLabels, toast, todayISO,
  wholeMoney, yearsToShow,
} from './ui.js';

const INCOME = { name: 'Income', color: 'var(--series-1)' };
const EXPENSES = { name: 'Expenses', color: 'var(--series-2)' };

const card = (title, aside, ...content) => h('section', { class: 'card' },
  h('header', {}, h('h2', {}, title), aside), ...content);

function trendChart(months) {
  const labels = shortMonthLabels(months.map((m) => m.month));
  return columnChart({
    label: 'Income and expenses by month',
    series: [INCOME, EXPENSES],
    groups: months.map((m, i) => ({ label: labels[i], fullLabel: monthLabel(m.month), values: [m.income, m.expense] })),
  });
}

function budgetMeter({ name, spent, budget }) {
  const ratio = spent / budget;
  const over = spent > budget;
  const level = over ? 'critical' : ratio >= 0.8 ? 'warning' : '';
  const status = over ? `⚠ Over by ${money(spent - budget)}`
    : `${ratio >= 0.8 ? '! ' : ''}${money(budget - spent)} left`;
  return h('div', { class: 'meter' },
    h('div', { class: 'top' }, h('span', { class: 'name' }, name),
      h('span', { class: 'num' }, `${money(spent)} of ${wholeMoney(budget)}`)),
    h('div', { class: 'track' }, h('div', { class: level, style: { width: `${Math.min(100, ratio * 100)}%` } })),
    h('p', { class: 'status' }, status));
}

// Dashboard

function welcome() {
  const loadSample = async (event) => {
    event.target.disabled = true;
    try {
      await api('sample', { method: 'POST' });
      state.setup = await api('setup');
      state.month = todayISO().slice(0, 7);
      toast('Sample data added. You can delete it all in Settings.');
    } catch (error) { toast(error.message); }
    state.refresh();
  };
  return h('section', { class: 'card empty' },
    h('h2', {}, 'Start tracking your money'),
    h('p', {}, 'Add your first income or expense, or load six months of made-up data to look around.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: () => editTransaction() }, 'Add transaction'),
      h('button', { type: 'button', onclick: loadSample }, 'Load sample data')));
}

export async function dashboardView() {
  if (!state.setup.hasTransactions) return welcome();
  const d = await api(`dashboard?month=${state.month}`);
  const { income, expense, net } = d.totals;
  const previousName = d.previousMonth.slice(0, 4) === d.month.slice(0, 4) ? monthLabel(d.previousMonth, 'short') : monthLabel(d.previousMonth);
  const compared = d.inProgress ? `1–${d.throughDay} ${previousName}` : previousName;

  const change = (now, before, upIsGood) => {
    if (!d.hasPrevious || !before) return h('dd', { class: 'note' }, `Nothing to compare in ${compared}`);
    const percent = Math.round(((now - before) / before) * 100);
    if (percent === 0) return h('dd', { class: 'note' }, `Same as ${compared}`);
    return h('dd', { class: 'note' },
      h('span', { class: percent > 0 === upIsGood ? 'better' : 'worse' }, `${percent > 0 ? '▲' : '▼'} ${Math.abs(percent)}%`),
      ` vs ${compared}`);
  };
  const budgeted = d.budgets.reduce((sum, b) => sum + b.budget, 0);
  const budgetLeft = budgeted - d.budgets.reduce((sum, b) => sum + b.spent, 0);

  const figure = (label, value, note, hero) => h('div', { class: hero ? 'hero' : '' },
    h('dt', {}, label), h('dd', { class: 'value' }, value), note);
  const paceSeries = [
    { name: monthLabel(d.month), color: 'var(--series-1)', values: d.pace.current },
    { name: monthLabel(d.previousMonth), color: 'var(--field)', values: d.pace.previous },
  ];

  return h('div', {},
    h('dl', { class: 'figures' },
      figure(net < 0 ? 'Overspent this month' : 'Left over this month', wholeMoney(Math.abs(net)),
        h('dd', { class: 'note' }, income ? `${Math.round((net / income) * 100)}% of income` : 'No income recorded'), true),
      figure('Income', wholeMoney(income), change(income, d.previousTotals.income, true)),
      figure('Expenses', wholeMoney(expense), change(expense, d.previousTotals.expense, false)),
      figure(budgetLeft < 0 ? 'Over budget' : 'Budget left', budgeted ? wholeMoney(Math.abs(budgetLeft)) : '–',
        h('dd', { class: 'note' }, budgeted ? `of ${wholeMoney(budgeted)} budgeted` : h('a', { href: '#budgets' }, 'Set a budget')))),
    h('div', { class: 'grid' },
      card('Spending through the month', legend(paceSeries, true),
        lineChart({ series: paceSeries, label: 'Total spending by day of the month' })),
      card('Income and expenses', legend([INCOME, EXPENSES]), trendChart(d.trend)),
      card('Where it went', null, d.categories.length
        ? rankedBars(d.categories.map((c) => ({ name: c.name, value: c.total, note: `${Math.round((c.total / expense) * 100)}% of spending` })))
        : h('p', { class: 'muted' }, 'No expenses this month.')),
      card('Budgets', h('a', { href: '#budgets' }, 'Edit budgets'), d.budgets.length
        ? h('div', { class: 'meters' }, d.budgets.map(budgetMeter))
        : h('p', { class: 'muted' }, 'You have not set any budgets for this month.'))));
}

// Budgets

export async function budgetsView() {
  const budgets = await api(`budgets?month=${state.month}`);
  return card(`Budgets for ${monthLabel(state.month)}`, null,
    h('p', { class: 'muted' }, 'A budget carries on into later months until you change it. Earlier months keep the budget they had.'),
    h('div', {}, budgets.map((b) => {
      const id = `budget-${b.id}`;
      return h('div', { class: 'budget' },
        b.budget ? budgetMeter(b) : h('div', { class: 'meter' },
          h('div', { class: 'top' }, h('span', { class: 'name' }, b.name), h('span', { class: 'num' }, `${money(b.spent)} spent`)),
          h('p', { class: 'status' }, 'No budget')),
        h('form', {
          onsubmit: onSubmit(async (data) => {
            await api(`budgets/${b.id}`, { method: 'PUT', body: { month: state.month, amount: data.get('amount').trim() || '0' } });
            toast(`${b.name} budget saved.`);
            state.refresh();
          }),
        },
          h('label', { class: 'sr', for: id }, `${b.name} budget in ${currencySymbol()}`),
          h('input', {
            id, name: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: 'No budget',
            pattern: '\\d{1,9}(\\.\\d{1,2})?', title: 'A number with up to two decimal places',
            value: b.budget ? (b.budget / 100).toFixed(b.budget % 100 ? 2 : 0) : null,
          }),
          h('button', { type: 'submit', 'aria-label': `Save ${b.name} budget` }, 'Save')));
    })));
}

// Reports

let reportRange = '6';

export async function reportsView() {
  const now = todayISO().slice(0, 7);
  const year = Number(now.slice(0, 4));
  const ranges = {
    1: ['This month', now, now],
    3: ['Last 3 months', addMonths(now, -2), now],
    6: ['Last 6 months', addMonths(now, -5), now],
    12: ['Last 12 months', addMonths(now, -11), now],
  };
  for (const y of yearsToShow(state.setup.firstYear)) {
    ranges[`y${y}`] = [y === year ? `${y} so far` : `${y}`, `${y}-01`, y === year ? now : `${y}-12`];
  }
  const [, from, to] = ranges[reportRange] ?? ranges[6];
  const query = `from=${from}&to=${to}`;
  const r = await api(`reports?${query}`);
  const title = from === to ? monthLabel(from) : `${monthLabel(from)} to ${monthLabel(to)}`;
  const months = r.months.map((m) => m.month);
  const shortLabels = shortMonthLabels(months);

  const controls = h('div', { class: 'row no-print' },
    h('label', { class: 'sr', for: 'range' }, 'Period'),
    h('select', { id: 'range', style: { width: 'auto' }, onchange: (e) => { reportRange = e.target.value; state.refresh(); } },
      Object.entries(ranges).map(([key, [text]]) => h('option', { value: key, selected: key === reportRange }, text))),
    state.setup.hosted
      ? h('button', { type: 'button', onclick: () => api(`export.csv?${query}`).catch((error) => toast(error.message)) }, 'Download CSV')
      : h('a', { class: 'button', href: `/api/export.csv?${query}`, download: true }, 'Download CSV'),
    !state.setup.hosted && h('button', { type: 'button', onclick: () => window.print() }, 'Print or save as PDF'));

  if (!r.categories.length) {
    return h('div', { class: 'stack' }, controls,
      h('section', { class: 'card empty' }, h('h2', {}, `Nothing recorded for ${title}`), h('p', {}, 'Choose another period, or add some transactions.')));
  }

  const rows = (type) => r.categories.filter((c) => c.type === type).map((c) => h('tr', {},
    h('th', { scope: 'row' }, c.name),
    months.map((m) => h('td', { class: 'num' }, c.byMonth[m] ? wholeMoney(c.byMonth[m]) : '–')),
    h('td', { class: 'num' }, h('strong', {}, wholeMoney(c.total)))));
  const totalRow = (label, key) => h('tr', {}, h('th', { scope: 'row' }, label),
    r.months.map((m) => h('td', { class: 'num' }, wholeMoney(m[key]))), h('td', { class: 'num' }, wholeMoney(r.totals[key])));
  const table = (label, type, key) => h('table', {},
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, label),
      shortLabels.map((text) => h('th', { scope: 'col', class: 'num' }, text)), h('th', { scope: 'col', class: 'num' }, 'Total'))),
    h('tbody', {}, rows(type)),
    h('tfoot', {}, totalRow(`Total ${key === 'income' ? 'income' : 'expenses'}`, key)));

  const figure = (label, value, note) => h('div', {}, h('dt', {}, label), h('dd', { class: 'value' }, value), note && h('dd', { class: 'note' }, note));
  const active = r.months.filter((m) => m.income || m.expense).length;
  return h('div', { class: 'stack' }, controls,
    h('h2', {}, title),
    h('dl', { class: 'figures', style: { margin: 0 } },
      figure('Net', wholeMoney(r.totals.net), r.totals.income ? `${Math.round((r.totals.net / r.totals.income) * 100)}% of income` : null),
      figure('Income', wholeMoney(r.totals.income)),
      figure('Expenses', wholeMoney(r.totals.expense)),
      figure('Average monthly expenses', wholeMoney(r.totals.expense / active), `Over ${active} month${active === 1 ? '' : 's'} with activity`)),
    card('Income and expenses', legend([INCOME, EXPENSES]), trendChart(r.months)),
    card('Expenses by category', null, h('div', { class: 'scroll' }, table('Category', 'expense', 'expense'))),
    card('Income by category', null, h('div', { class: 'scroll' }, table('Category', 'income', 'income'))));
}

// Years

export async function yearsView() {
  if (!state.setup.hasTransactions) return welcome();
  const { years, totals } = await api('years');
  const newestFirst = years.toReversed();
  const name = (y) => `${y.year}${y.inProgress ? ' so far' : ''}`;
  const saved = (y) => (y.income ? `${Math.round((y.net / y.income) * 100)}%` : '–');
  const openYear = (year) => () => { reportRange = `y${year}`; location.hash = '#reports'; };
  const figure = (label, value, note) => h('div', {}, h('dt', {}, label), h('dd', { class: 'value' }, value), note && h('dd', { class: 'note' }, note));
  const row = (first, y) => h('tr', {}, h('th', { scope: 'row' }, first),
    ...[wholeMoney(y.income), wholeMoney(y.expense), wholeMoney(y.net), saved(y)].map((x) => h('td', { class: 'num' }, x)));
  const span = years.length === 1 ? `${years[0].year}` : `${years[0].year} to ${years.at(-1).year}`;
  return h('div', { class: 'stack' },
    h('dl', { class: 'figures three', style: { margin: 0 } },
      figure(totals.net < 0 ? 'Overspent, all years' : 'Left over, all years', wholeMoney(Math.abs(totals.net)), span),
      figure('Income, all years', wholeMoney(totals.income)),
      figure('Expenses, all years', wholeMoney(totals.expense))),
    card('Income and expenses by year', legend([INCOME, EXPENSES]), columnChart({
      label: 'Income and expenses by year', heading: 'Year', series: [INCOME, EXPENSES],
      groups: years.map((y) => ({ label: `${y.year}`, fullLabel: name(y), values: [y.income, y.expense] })),
    })),
    card('Every year', null,
      h('p', { class: 'muted' }, 'Choose a year to see its months and categories.'),
      h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Year', 'Income', 'Expenses', 'Left over', 'Share left'].map((x, i) => h('th', { scope: 'col', class: i ? 'num' : '' }, x)))),
        h('tbody', {}, newestFirst.map((y) => row(h('button', { type: 'button', class: 'quiet', onclick: openYear(y.year) }, name(y)), y))),
        h('tfoot', {}, row('All years', { ...totals }))))));
}

// Insights

const TONES = { good: ['✓', 'Good news'], warning: ['!', 'Watch'], critical: ['✕', 'Problem'], info: ['i', 'Note'] };

const insightList = (items) => h('ul', { class: 'insights' }, items.map(({ tone, title, detail }) => {
  const [icon, label] = TONES[tone];
  return h('li', {}, h('span', { class: `tone ${tone}`, role: 'img', 'aria-label': label }, icon),
    h('div', {}, h('h3', {}, title), h('p', {}, detail)));
}));

export async function insightsView() {
  const { calculated, ai } = await api(`insights?month=${state.month}`);
  if (!calculated.length) {
    return h('section', { class: 'card empty' }, h('h2', {}, `Nothing to analyse in ${monthLabel(state.month)}`),
      h('p', {}, 'Insights appear once this month has some transactions.'));
  }

  const month = state.month;
  const problem = h('p', { class: 'error', role: 'alert' });
  const button = h('button', {
    type: 'button', class: ai && !ai.outdated ? '' : 'primary',
    onclick: async () => {
      const text = button.textContent;
      button.disabled = true;
      button.textContent = 'Analysing…';
      problem.textContent = '';
      try {
        await api('insights', { method: 'POST', body: { month } });
        state.refresh();
      } catch (error) {
        problem.textContent = error.message;
        button.disabled = false;
        button.textContent = text;
      }
    },
  }, ai ? 'Analyse again' : 'Analyse with Claude');

  return h('div', { class: 'stack' },
    card('AI analysis', button,
      problem,
      ai ? h('div', {},
        h('p', { class: 'lead' }, ai.summary),
        insightList(ai.observations),
        ai.suggestions.length > 0 && h('h3', { class: 'sub-head' }, 'What you could try'),
        h('ul', { class: 'insights' }, ai.suggestions.map((s) => h('li', {},
          h('span', { class: 'tone', 'aria-hidden': 'true' }, '→'),
          h('div', {}, h('h3', {}, s.title), h('p', {}, s.detail),
            s.monthly_saving > 0 && h('p', { class: 'small' }, `Could save about ${wholeMoney(s.monthly_saving * 100)} a month`))))),
        h('p', { class: 'muted small sub-head' },
          `Written by Claude on ${new Date(ai.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. AI can make mistakes, so check anything important.`,
          ai.outdated && ' The figures have changed since then.'))
        : h('p', { class: 'muted' }, 'Claude looks for patterns across your categories, budgets and recent months, then suggests what to change. It is sent category names, budgets and totals, never individual transactions or descriptions.',
          state.setup.hosted && ' Each analysis uses your own Claude allowance.')),
    card('From your numbers', null, insightList(calculated)));
}

// Settings

export async function settingsView() {
  const { categories, currencies, currency } = state.setup;
  const reload = async (message) => {
    state.setup = await api('setup');
    setCurrency(state.setup.currency);
    toast(message);
    state.refresh();
  };
  const attempt = (work) => async () => {
    try { await work(); } catch (error) { toast(error.message); }
  };
  const chips = (type) => h('ul', { class: 'chips' }, categories.filter((c) => c.type === type).map((c) => h('li', {}, c.name,
    h('button', {
      type: 'button', class: 'quiet', 'aria-label': `Remove ${c.name}`,
      onclick: attempt(async () => {
        await api(`categories/${c.id}`, { method: 'DELETE' });
        await reload(`${c.name} removed.`);
      }),
    }, '✕'))));

  const passwordField = (name, label, autocomplete) => h('label', {}, h('span', {}, label),
    h('input', { name, type: 'password', required: true, autocomplete, minlength: name === 'newPassword' ? 10 : null, maxlength: 200 }));

  return h('div', { class: 'stack' },
    card('Currency', null,
      h('label', { style: { display: 'block', maxWidth: '200px' } }, h('span', {}, 'Show amounts in'),
        h('select', {
          onchange: (e) => attempt(async () => {
            await api('settings', { method: 'PUT', body: { currency: e.target.value } });
            await reload('Currency changed.');
          })(),
        }, currencies.map((c) => h('option', { value: c, selected: c === currency }, c)))),
      h('p', { class: 'muted small' }, 'This changes the symbol only. Existing amounts are not converted.')),
    card('Categories', null,
      h('h3', {}, 'Expenses'), chips('expense'), h('h3', {}, 'Income'), chips('income'),
      h('form', {
        onsubmit: onSubmit(async (data) => {
          await api('categories', { method: 'POST', body: { name: data.get('name'), type: data.get('type') } });
          await reload('Category added.');
        }),
      },
        h('div', { class: 'inline' },
          h('label', {}, h('span', {}, 'New category'), h('input', { name: 'name', required: true, maxlength: 40, autocomplete: 'off' })),
          h('label', {}, h('span', {}, 'Type'), h('select', { name: 'type' }, h('option', { value: 'expense' }, 'Expense'), h('option', { value: 'income' }, 'Income'))),
          h('button', { type: 'submit' }, 'Add category')),
        h('p', { class: 'error', role: 'alert' }))),
    card('Your data', null,
      h('p', { class: 'muted' }, 'Download a CSV from Reports first if you want a copy.'),
      h('p', { style: { marginTop: '12px' } }, h('button', {
        type: 'button', class: 'danger',
        onclick: attempt(async () => {
          const sure = await confirmDialog({
            title: 'Delete everything?',
            detail: 'This permanently deletes every transaction, budget, custom category and saved analysis. It cannot be undone.',
            action: 'Delete everything',
          });
          if (!sure) return;
          await api('data', { method: 'DELETE' });
          await reload('All data deleted.');
        }),
      }, 'Delete all data'))),
    state.setup.email && card('Account', h('span', { class: 'muted' }, state.setup.email),
      h('form', {
        class: 'form narrow',
        onsubmit: onSubmit(async (data, form) => {
          await api('password', { method: 'PUT', body: { password: data.get('password'), newPassword: data.get('newPassword') } });
          form.reset();
          toast('Password changed. Your other devices have been signed out.');
        }),
      },
        passwordField('password', 'Current password', 'current-password'),
        passwordField('newPassword', 'New password (at least 10 characters)', 'new-password'),
        h('p', { class: 'error', role: 'alert' }),
        h('div', {}, h('button', { type: 'submit' }, 'Change password'))),
      h('details', { class: 'delete-account' }, h('summary', {}, 'Delete my account'),
        h('form', {
          class: 'form narrow',
          onsubmit: onSubmit(async (data) => {
            await api('account', { method: 'DELETE', body: { password: data.get('password') } });
            location.replace('/');
          }),
        },
          h('p', { class: 'muted' }, 'This permanently deletes your account and everything in it. It cannot be undone.'),
          passwordField('password', 'Your password', 'current-password'),
          h('p', { class: 'error', role: 'alert' }),
          h('div', {}, h('button', { type: 'submit', class: 'danger' }, 'Delete my account'))))));
}
