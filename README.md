# Smart Expense Tracker

A full-stack personal finance website. Each person has their own account and private data.

- **Income and expenses:** add, edit, delete, search and filter transactions, with your own categories
- **Interactive charts:** daily spending pace, income against expenses, and spending by category
- **Monthly budgets:** a limit per category that carries forward until you change it
- **All years:** income, expenses and what was left over for every year, side by side
- **Any year:** pick a year to see its months, or a full-year report
- **Financial reports:** 1 to 12 months, or any year, by category, with CSV download and a print or PDF layout
- **Spending insights:** calculated instantly from your numbers, plus an optional AI analysis by Claude

## Run it

You need [Node.js](https://nodejs.org) 22.13 or later.

```bash
npm install
npm start
```

Open <http://127.0.0.1:3000> and create an account. You can then load six months of sample data to look around.

If you used the earlier version without accounts, the first account you create takes over its data.

## AI insights

Everything except the **Analyse with Claude** button works without this. To turn it on, sign in or provide a key, then restart the app:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

To use a key, copy `.env.example` to `.env` and fill in `ANTHROPIC_API_KEY`. Git ignores `.env`; never commit it.

- **What is sent:** category names, budgets, and monthly totals. Individual transactions and descriptions are not sent.
- **Cost:** each click makes one paid API request, charged to the site owner. Each user can run `AI_DAILY_LIMIT` a day. Results are saved, so revisiting the page costs nothing.
- **Model:** `claude-opus-5-6`, which requires 30-day data retention by Anthropic. Set `CLAUDE_MODEL` to change it.
- **Fallback:** if a safety check declines a request, the API retries it on another Claude model.

## Settings

Optional, in `.env`:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `DB_PATH` | `data/expenses.db` | Database file |
| `ALLOW_SIGNUPS` | `true` | Set to `false` to stop new accounts |
| `AI_DAILY_LIMIT` | `10` | AI analyses per user per day |
| `TRUST_PROXY` | `0` | Number of proxies in front of the app |
| `NODE_ENV` | | Set to `production` online, so sign-in cookies need HTTPS |

## Put it online

Use any host that runs Docker containers and offers HTTPS and a **persistent disk**. The included `Dockerfile` sets `NODE_ENV=production`.

1. Mount the disk at `/data`. Without it, every redeploy erases all accounts and data.
2. Run a single instance, because SQLite is one file on one disk.
3. Set `TRUST_PROXY=1` if the host puts one proxy in front of the app, as most do. Sign-in limits depend on it.
4. Add `ANTHROPIC_API_KEY` as a secret in the host's settings if you want AI analysis.
5. Create your own account first, then consider `ALLOW_SIGNUPS=false`. With open sign-ups, anyone can use your AI allowance.
6. Use `/api/health` as the health check, and back up the disk.

There is no email service, so the site cannot verify addresses or send password resets. To reset a password, run this where the app runs (in Docker, `node server/reset-password.js someone@example.com`):

```bash
npm run reset-password -- someone@example.com
```

Vercel and other serverless hosts do not suit this version: they keep no files between requests, so the database would be lost. Using one means moving `server/db.js` to a hosted database first.

## The claude.ai version

`npm run build:live` puts a version in `dist/` that runs as a claude.ai page. It has the same screens and calculations, but no server: people sign in with their Claude account, each person's data is stored in their private part of the page's database, and AI analysis uses the viewer's own Claude allowance. It has no print button. Data is not shared between this version and the website.

## How it is built

Express and Node's built-in SQLite on the server; plain JavaScript modules and SVG charts in the browser, with no build step.

```
server/
  index.js      starts the server
  app.js        API routes
  auth.js       accounts, sessions and passwords
  db.js         database tables and queries
  insights.js   the Claude request
  reset-password.js
shared/         used by the website and the claude.ai version
  reports.js    totals, budgets, dashboard and CSV
  insights.js   calculated insights and the instructions for Claude
  validate.js   input checks
  categories.js, sample.js, dates.js
public/
  js/main.js          sign-in state and navigation
  js/landing.js       public page with sign-in and sign-up
  js/views.js         dashboard, budgets, reports, insights, settings
  js/transactions.js  transaction list and form
  js/charts.js        charts
live/
  backend.js    the API for the claude.ai version, run in the browser
  build.js      collects that version into dist/
test/
```

- Passwords are hashed with scrypt. Session cookies are hidden from scripts, and only a hash of each is stored.
- Every query is limited to the signed-in user, and tests check that accounts cannot reach each other's data.
- Money is stored as whole cents, pence or paise, never as decimals, so totals are exact.
- A month in progress is compared with the same days of earlier months.
- Changing the currency changes the symbol; it does not convert amounts.

```bash
npm test
```
