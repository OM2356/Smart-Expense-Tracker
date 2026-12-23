import { api, h, onSubmit } from './ui.js';

const FEATURES = [
  ['See where it goes', 'Interactive charts compare this month with the last, day by day and category by category.'],
  ['Budgets that warn you', 'Set a monthly limit for any category and see when you are close to it, not just when you are over.'],
  ['Reports you can keep', 'Totals by month and category for any year, and income against expenses for every year, ready to print or download.'],
  ['Insights you can act on', 'Spot unusual spending straight away, or ask Claude for a fuller review with suggestions.'],
];

function accountForm({ allowSignups, onSignedIn }) {
  const box = h('section', { class: 'card', id: 'account' });
  const show = (mode, focus = true) => {
    const joining = mode === 'register';
    const email = h('input', { name: 'email', type: 'email', required: true, maxlength: 254, autocomplete: 'email' });
    box.replaceChildren(...[
      h('form', {
        class: 'form',
        onsubmit: onSubmit(async (data) => {
          await api(mode, { method: 'POST', body: { email: data.get('email'), password: data.get('password') } });
          await onSignedIn();
        }),
      },
        h('h2', {}, joining ? 'Create your account' : 'Sign in'),
        h('label', {}, h('span', {}, 'Email'), email),
        h('label', {}, h('span', {}, joining ? 'Password (at least 10 characters)' : 'Password'),
          h('input', {
            name: 'password', type: 'password', required: true, maxlength: 200, minlength: joining ? 10 : null,
            autocomplete: joining ? 'new-password' : 'current-password',
          })),
        h('p', { class: 'error', role: 'alert' }),
        h('button', { type: 'submit', class: 'primary' }, joining ? 'Create account' : 'Sign in')),
      allowSignups && h('p', { class: 'muted', style: { marginTop: '12px' } }, joining ? 'Already have an account?' : 'New here?',
        h('button', { type: 'button', class: 'quiet', onclick: () => show(joining ? 'login' : 'register') }, joining ? 'Sign in' : 'Create an account')),
    ].filter(Boolean));
    if (focus) email.focus();
  };
  show(allowSignups ? 'register' : 'login', false);
  return { box, show };
}

/** On claude.ai people are already signed in to Claude, so there is no separate password. */
function claudeSignIn({ onSignedIn }) {
  const box = h('section', { class: 'card', id: 'account' },
    h('form', {
      class: 'form',
      onsubmit: onSubmit(async () => {
        await api('login', { method: 'POST' });
        await onSignedIn();
      }),
    },
      h('h2', {}, 'Sign in'),
      h('p', { class: 'muted' }, 'Use the Claude account you are signed in with. There is no extra password, and other people cannot see your transactions.'),
      h('p', { class: 'error', role: 'alert' }),
      h('button', { type: 'submit', class: 'primary' }, 'Continue with Claude')));
  return { box, show: () => box.querySelector('button').click() };
}

export function landingView(options) {
  const { box, show } = options.hosted ? claudeSignIn(options) : accountForm(options);
  return h('div', {},
    h('header', { class: 'site-head' },
      h('p', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '', width: 28, height: 28 }), 'Smart Expense Tracker'),
      h('button', { type: 'button', onclick: () => show('login') }, 'Sign in')),
    h('div', { class: 'hero-area' },
      h('div', {},
        h('h1', {}, 'Know where your money went before the month ends'),
        h('p', { class: 'pitch' }, 'Record what comes in and goes out, set budgets that fit, and see how this month is shaping up while you can still change it.')),
      box),
    h('figure', { class: 'preview' }, h('img', {
      src: 'dashboard.png', width: 2560, height: 2468,
      alt: 'The dashboard with sample data: money left over, spending through the month, income against expenses, and budgets.',
    })),
    h('div', { class: 'features' }, FEATURES.map(([title, text]) => h('section', {}, h('h2', {}, title), h('p', {}, text)))));
}
