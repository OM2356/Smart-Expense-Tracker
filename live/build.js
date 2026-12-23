// Collects the files of the claude.ai version into dist/. Run with: npm run build:live
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/live', { recursive: true });
cpSync('public/js', 'dist/js', { recursive: true });
cpSync('shared', 'dist/shared', { recursive: true });
for (const name of ['styles.css', 'icon.svg', 'dashboard.png']) cpSync(`public/${name}`, `dist/${name}`);
for (const name of ['backend.js', 'start.js']) cpSync(`live/${name}`, `dist/live/${name}`);

const page = readFileSync('public/index.html', 'utf8')
  .replace('js/main.js', 'live/start.js')
  .replace('</title>', `</title>
  <meta name="claude:search" content="A personal expense tracker and budget planner. Record income and expenses, set monthly budgets by category, see charts of spending, make reports and export them, and ask Claude for spending insights. A dashboard with figures, line and bar charts, and a side menu.">`);
writeFileSync('dist/index.html', page);
