import { state } from './state.js';
import { api, currencySymbol, dateLabel, h, money, monthLabel, onSubmit, toast, todayISO } from './ui.js';

const payload = (t) => ({
  category_id: t.category_id, amount: (t.amount_minor / 100).toFixed(2), date: t.date, description: t.description,
});

/** Opens the add or edit form. */
export function editTransaction(existing) {
  const type = existing?.type ?? 'expense';
  const today = todayISO();
  // When browsing an earlier month, start there instead of on today's date.
  const date = existing?.date ?? (state.month === today.slice(0, 7) ? today : `${state.month}-01`);
  const category = h('select', { name: 'category_id', required: true });
  const fillCategories = (forType, selected) => {
    category.replaceChildren(...state.setup.categories.filter((c) => c.type === forType)
      .map((c) => h('option', { value: c.id, selected: c.id === selected }, c.name)));
  };
  fillCategories(type, existing?.category_id);

  const option = (value, text) => h('label', {},
    h('input', { type: 'radio', name: 'type', value, checked: value === type, onchange: () => fillCategories(value) }), text);

  const save = onSubmit(async (data) => {
    const saved = await api(existing ? `transactions/${existing.id}` : 'transactions', {
      method: existing ? 'PUT' : 'POST',
      body: Object.fromEntries(['category_id', 'amount', 'date', 'description'].map((k) => [k, data.get(k)])),
    });
    dialog.close();
    state.setup.hasTransactions = true;
    state.setup.firstYear = Math.min(state.setup.firstYear, Number(saved.date.slice(0, 4)));
    const elsewhere = saved.date.slice(0, 7) !== state.month;
    toast(`${existing ? 'Changes saved' : 'Transaction added'}${elsewhere ? ` in ${monthLabel(saved.date.slice(0, 7))}` : ''}.`);
    state.refresh();
  });

  const dialog = h('dialog', { 'aria-labelledby': 'transaction-title' },
    h('h2', { id: 'transaction-title' }, existing ? 'Edit transaction' : 'Add transaction'),
    h('form', { class: 'form', onsubmit: save },
      h('fieldset', { class: 'choice' }, h('legend', { class: 'sr' }, 'Type'), option('expense', 'Expense'), option('income', 'Income')),
      h('label', {}, h('span', {}, `Amount (${currencySymbol()})`),
        h('input', {
          name: 'amount', required: true, inputmode: 'decimal', autocomplete: 'off', autofocus: true,
          pattern: '\\d{1,9}(\\.\\d{1,2})?', title: 'A number with up to two decimal places, such as 12.50',
          value: existing && payload(existing).amount,
        })),
      h('label', {}, h('span', {}, 'Category'), category),
      h('label', {}, h('span', {}, 'Date'), h('input', { name: 'date', type: 'date', required: true, max: today, value: date })),
      h('label', {}, h('span', {}, 'Description (optional)'),
        h('input', { name: 'description', maxlength: 120, autocomplete: 'off', value: existing?.description })),
      h('p', { class: 'error', role: 'alert' }),
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'primary' }, existing ? 'Save changes' : 'Add transaction'),
        h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'))));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

async function remove(t) {
  try {
    await api(`transactions/${t.id}`, { method: 'DELETE' });
  } catch (error) {
    toast(error.message);
    return;
  }
  toast('Transaction deleted.', {
    label: 'Undo',
    run: async () => {
      try {
        await api('transactions', { method: 'POST', body: payload(t) });
        state.refresh();
      } catch (error) { toast(error.message); }
    },
  });
  state.refresh();
}

const filters = { text: '', type: '', category: '' };

export async function transactionsView() {
  const all = await api(`transactions?month=${state.month}`);
  if (!all.length) {
    return h('section', { class: 'card empty' },
      h('h2', {}, `No transactions in ${monthLabel(state.month)}`),
      h('p', {}, 'Add income and expenses to see them listed here.'),
      h('button', { type: 'button', class: 'primary', onclick: () => editTransaction() }, 'Add transaction'));
  }

  const body = h('tbody');
  const summary = h('p', { class: 'muted', role: 'status' });
  const draw = () => {
    const text = filters.text.trim().toLowerCase();
    const shown = all.filter((t) => (!filters.type || t.type === filters.type)
      && (!filters.category || String(t.category_id) === filters.category)
      && (!text || `${t.description} ${t.category}`.toLowerCase().includes(text)));
    const net = shown.reduce((sum, t) => sum + (t.type === 'income' ? t.amount_minor : -t.amount_minor), 0);
    summary.textContent = `${shown.length} of ${all.length} transactions, net ${money(net)}`;
    body.replaceChildren(...shown.map((t) => {
      const name = t.description || t.category;
      return h('tr', {},
        h('td', { class: 'muted' }, dateLabel(t.date)),
        h('td', { class: 'description' }, name),
        h('td', { class: 'muted' }, t.category),
        h('td', { class: 'num' }, `${t.type === 'income' ? '+' : '−'}${money(t.amount_minor)}`),
        h('td', { class: 'actions' },
          h('button', { type: 'button', class: 'quiet', 'aria-label': `Edit ${name}`, onclick: () => editTransaction(t) }, 'Edit'),
          h('button', { type: 'button', class: 'quiet danger', 'aria-label': `Delete ${name}`, onclick: () => remove(t) }, 'Delete')));
    }));
    if (!shown.length) body.append(h('tr', {}, h('td', { colspan: 5 }, 'Nothing matches these filters.')));
  };
  const choose = (key, label, options) => h('label', {}, h('span', {}, label),
    h('select', { onchange: (e) => { filters[key] = e.target.value; draw(); } },
      options.map(([value, text]) => h('option', { value, selected: String(value) === filters[key] }, text))));

  // A category deleted in Settings must not leave an invisible filter behind.
  if (!state.setup.categories.some((c) => String(c.id) === filters.category)) filters.category = '';
  draw();
  return h('div', {},
    h('div', { class: 'filters' },
      h('label', {}, h('span', {}, 'Search'),
        h('input', { type: 'search', value: filters.text, oninput: (e) => { filters.text = e.target.value; draw(); } })),
      choose('type', 'Type', [['', 'All'], ['expense', 'Expenses'], ['income', 'Income']]),
      choose('category', 'Category', [['', 'All'], ...state.setup.categories.map((c) => [c.id, c.name])])),
    h('section', { class: 'card' },
      h('header', {}, summary),
      h('div', { class: 'scroll' }, h('table', { class: 'transactions' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Description'), h('th', {}, 'Category'),
          h('th', { class: 'num' }, 'Amount'), h('th', {}, h('span', { class: 'sr' }, 'Actions')))),
        body))));
}
