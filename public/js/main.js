import { landingView } from './landing.js';
import { state } from './state.js';
import { editTransaction, transactionsView } from './transactions.js';
import { addMonths, api, h, monthLabel, setCurrency, toast, todayISO, yearsToShow } from './ui.js';
import { budgetsView, dashboardView, insightsView, reportsView, settingsView, yearsView } from './views.js';

const VIEWS = {
  dashboard: { title: 'Dashboard', render: dashboardView, monthly: true },
  transactions: { title: 'Transactions', render: transactionsView, monthly: true },
  budgets: { title: 'Budgets', render: budgetsView, monthly: true },
  reports: { title: 'Reports', render: reportsView },
  years: { title: 'Years', render: yearsView },
  insights: { title: 'Insights', render: insightsView, monthly: true },
  // Not #settings, which claude.ai keeps for itself.
  options: { title: 'Settings', render: settingsView },
};

const main = document.getElementById('view');
const side = document.querySelector('.side');

function monthPicker() {
  const thisMonth = todayISO().slice(0, 7);
  const go = (month) => () => { state.month = month; render(); };
  return h('div', { class: 'month', role: 'group', 'aria-label': 'Month' },
    state.month !== thisMonth && h('button', { type: 'button', class: 'quiet', onclick: go(thisMonth) }, 'This month'),
    h('button', { type: 'button', 'aria-label': 'Previous month', onclick: go(addMonths(state.month, -1)) }, '‹'),
    h('strong', { 'aria-live': 'polite' }, monthLabel(state.month).replace(/\s*\d{4}\s*/, '')),
    h('select', {
      'aria-label': 'Year',
      onchange: (e) => {
        const month = `${e.target.value}${state.month.slice(4)}`;
        go(month > thisMonth ? thisMonth : month)();
      },
    }, yearsToShow(Math.min(state.setup.firstYear, Number(state.month.slice(0, 4))))
      .map((year) => h('option', { value: year, selected: state.month.startsWith(`${year}-`) }, year))),
    h('button', {
      type: 'button', 'aria-label': 'Next month', disabled: state.month >= thisMonth, onclick: go(addMonths(state.month, 1)),
    }, '›'));
}

let latest = 0;
async function render() {
  if (!state.setup) return;
  const turn = ++latest;
  const name = location.hash.slice(1) in VIEWS ? location.hash.slice(1) : 'dashboard';
  const view = VIEWS[name];
  document.title = `${view.title} – Smart Expense Tracker`;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${name}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  let content;
  try {
    content = await view.render();
  } catch (error) {
    content = h('section', { class: 'card empty' }, h('h2', {}, 'This page could not be loaded'), h('p', {}, error.message),
      h('button', { type: 'button', onclick: render }, 'Try again'));
  }
  // Ignore a slow response if the user has already moved on.
  if (turn !== latest || !state.setup) return;
  main.replaceChildren(h('header', { class: 'head' }, h('h1', {}, view.title), view.monthly && monthPicker()), content);
}

function showLanding({ allowSignups, hosted }) {
  latest++;
  state.setup = null;
  side.hidden = true;
  document.body.classList.add('signed-out');
  document.title = 'Smart Expense Tracker';
  main.replaceChildren(landingView({ allowSignups, hosted, onSignedIn: start }));
}

async function start() {
  try {
    const session = await api('session');
    if (!session.signedIn) {
      showLanding(session);
      return;
    }
    state.setup = await api('setup');
  } catch (error) {
    main.replaceChildren(h('section', { class: 'card empty' }, h('h1', {}, 'Could not start'), h('p', {}, error.message),
      h('button', { type: 'button', onclick: start }, 'Try again')));
    return;
  }
  setCurrency(state.setup.currency);
  document.body.classList.remove('signed-out');
  side.hidden = false;
  document.getElementById('email').textContent = state.setup.email ?? state.setup.account;
  await render();
}

state.refresh = render;
document.getElementById('add').onclick = () => editTransaction();
document.getElementById('sign-out').onclick = async () => {
  try {
    await api('logout', { method: 'POST' });
    // A full reload clears everything held in memory. On claude.ai the page cannot reload itself.
    if (state.setup?.hosted) await start();
    else location.replace('/');
  } catch (error) { toast(error.message); }
};
document.querySelector('.skip').onclick = (event) => { event.preventDefault(); main.focus(); };
window.addEventListener('hashchange', async () => {
  await render();
  window.scrollTo(0, 0);
});
// The session ran out or was ended on another device.
window.addEventListener('signed-out', () => {
  if (!state.setup) return;
  state.setup = null;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  toast('You have been signed out. Sign in again to continue.');
  start();
});

start();
