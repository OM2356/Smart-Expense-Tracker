/** Builds an element. Children are added as text, so user input can never become HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  apply(el, props);
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export function svg(tag, props = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  apply(el, props);
  el.append(...children.flat());
  return el;
}

function apply(el, props) {
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'style') Object.assign(el.style, value);
    else el.setAttribute(key, value === true ? '' : value);
  }
}

async function callServer(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check that the app is still running.');
  }
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (response.status === 401) window.dispatchEvent(new Event('signed-out'));
  if (!response.ok) throw new Error(data?.error ?? 'Something went wrong.');
  return data;
}

// The claude.ai version swaps this for a backend that runs in the browser.
let backend = callServer;
export const setBackend = (value) => { backend = value; };
export const api = (path, options) => backend(path, options);

let toastTimer;
export function toast(message, action) {
  const box = document.getElementById('toast');
  const clear = () => box.replaceChildren();
  box.replaceChildren(h('span', {}, message));
  if (action) {
    box.append(h('button', { type: 'button', onclick: () => { clear(); action.run(); } }, action.label));
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(clear, 7000);
}

/** Runs a form's save, showing any problem inside the form and blocking double submits. */
export function onSubmit(save) {
  return async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('[type=submit]');
    const error = form.querySelector('.error');
    button.disabled = true;
    if (error) error.textContent = '';
    try {
      await save(new FormData(form), form);
    } catch (problem) {
      if (error) error.textContent = problem.message;
      else toast(problem.message);
    } finally {
      button.disabled = false;
    }
  };
}

export function confirmDialog({ title, detail, action }) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { 'aria-labelledby': 'confirm-title' },
      h('div', { class: 'form' },
        h('h2', { id: 'confirm-title' }, title),
        h('p', {}, detail),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'danger', onclick: () => dialog.close('yes') }, action),
          h('button', { type: 'button', autofocus: true, onclick: () => dialog.close() }, 'Cancel'))));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Formatting
let currency = 'USD';
export const setCurrency = (value) => { currency = value; };
const formatMoney = (minor, options) => new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...options }).format(minor / 100);
export const money = (minor) => formatMoney(minor);
export const wholeMoney = (minor) => formatMoney(minor, { maximumFractionDigits: 0 });
export const axisMoney = (minor, max) => (max >= 1_000_000
  ? formatMoney(minor, { notation: 'compact', maximumFractionDigits: 1 })
  : wholeMoney(minor));
export const currencySymbol = () => new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
  .formatToParts(0).find((p) => p.type === 'currency').value;

const pad = (n) => String(n).padStart(2, '0');
export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function addMonths(month, count) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + count, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
export function monthLabel(month, style = 'long') {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: style, year: style === 'long' ? 'numeric' : undefined });
}
/** Short labels for a run of months, with the year on the first month and on every January. */
export const shortMonthLabels = (months) => months.map((month, i) => {
  const name = monthLabel(month, 'short');
  return i === 0 || month.endsWith('-01') ? `${name} ’${month.slice(2, 4)}` : name;
});
/** The years to choose from, newest first: back to the first transaction, and at least five years. */
export function yearsToShow(firstYear) {
  const now = new Date().getFullYear();
  const first = Math.min(firstYear, now - 4);
  return Array.from({ length: now - first + 1 }, (_, i) => now - i);
}
export function dateLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
