import { axisMoney, h, money, svg, wholeMoney } from './ui.js';

const MARGIN = { top: 12, right: 8, bottom: 26, left: 58 };

function niceScale(max) {
  if (max <= 0) return { top: 100, ticks: [0, 100] };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough);
  const count = Math.ceil(max / step);
  return { top: step * count, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
}

/** Redraws a chart at its real width, so text stays the same size on every screen. */
function responsive(draw) {
  const box = h('div', { class: 'chart' });
  let lastWidth = 0;
  new ResizeObserver(() => {
    const width = Math.floor(box.clientWidth);
    // The width can be tiny for a moment while the page is laid out.
    if (width < 120 || width === lastWidth) return;
    lastWidth = width;
    box.replaceChildren();
    draw(box, width);
  }).observe(box);
  return box;
}

function axis(root, scale, width, y) {
  for (const tick of scale.ticks) {
    root.append(
      svg('line', { class: 'gridline', x1: MARGIN.left, x2: width - MARGIN.right, y1: y(tick), y2: y(tick) }),
      svg('text', { x: MARGIN.left - 8, y: y(tick) + 4, 'text-anchor': 'end' }, axisMoney(tick, scale.top)),
    );
  }
}

function tooltip(box) {
  const tip = h('div', { class: 'tip', hidden: true });
  box.append(tip);
  return {
    show(x, title, rows) {
      tip.replaceChildren(h('p', {}, title), ...rows.map(({ color, value, name }) => h('div', {},
        h('span', { class: 'key line', style: { background: color } }),
        h('strong', {}, value), h('span', { class: 'muted' }, name))));
      tip.hidden = false;
      const left = x + 14 + tip.offsetWidth > box.clientWidth ? x - tip.offsetWidth - 14 : x + 14;
      tip.style.transform = `translate(${Math.max(0, left)}px, 8px)`;
    },
    hide() { tip.hidden = true; },
  };
}

export const legend = (series, line = false) => h('ul', { class: 'legend' }, series.map((s) => h('li', {},
  h('span', { class: `key${line ? ' line' : ''}`, style: { background: s.color } }), s.name)));

function dataTable(headings, rows) {
  return h('details', { class: 'data' }, h('summary', {}, 'View as a table'),
    h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, headings.map((x, i) => h('th', { scope: 'col', class: i ? 'num' : '' }, x)))),
      h('tbody', {}, rows.map(([first, ...rest]) => h('tr', {},
        h('th', { scope: 'row' }, first), rest.map((x) => h('td', { class: 'num' }, x))))))));
}

/** Grouped columns. `groups` is [{ label, fullLabel, values }], one value per series. */
export function columnChart({ groups, series, label, heading = 'Month' }) {
  const chart = responsive((box, width) => {
    const height = 240;
    const scale = niceScale(Math.max(...groups.flatMap((g) => g.values)));
    const base = height - MARGIN.bottom;
    const y = (v) => base - (v / scale.top) * (base - MARGIN.top);
    const band = (width - MARGIN.left - MARGIN.right) / groups.length;
    const barWidth = Math.max(2, Math.min(24, (band * 0.64 - 2) / series.length));
    const labelEvery = Math.ceil(36 / band);
    const root = svg('svg', { height, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label });
    axis(root, scale, width, y);
    box.append(root);
    const tip = tooltip(box);

    groups.forEach((group, i) => {
      const middle = MARGIN.left + band * (i + 0.5);
      const start = middle - (barWidth * series.length + 2 * (series.length - 1)) / 2;
      group.values.forEach((value, s) => {
        if (value <= 0) return;
        const x = start + s * (barWidth + 2);
        const tall = base - y(value);
        const r = Math.min(4, barWidth / 2, tall);
        root.append(svg('path', {
          d: `M${x} ${base}v${-(tall - r)}q0 ${-r} ${r} ${-r}h${barWidth - 2 * r}q${r} 0 ${r} ${r}v${tall - r}z`,
          style: { fill: series[s].color },
        }));
      });
      if ((groups.length - 1 - i) % labelEvery === 0) {
        root.append(svg('text', { x: middle, y: height - 6, 'text-anchor': 'middle' }, group.label));
      }
      const show = () => tip.show(middle, group.fullLabel,
        series.map((s, n) => ({ color: s.color, name: s.name, value: money(group.values[n]) })));
      root.append(svg('rect', {
        class: 'hit', x: MARGIN.left + band * i, y: MARGIN.top, width: band, height: base - MARGIN.top,
        tabindex: 0, role: 'img',
        'aria-label': `${group.fullLabel}: ${series.map((s, n) => `${s.name} ${money(group.values[n])}`).join(', ')}`,
        onpointerenter: show, onfocus: show, onpointerleave: tip.hide, onblur: tip.hide,
      }));
    });
  });
  return h('div', {}, chart, dataTable([heading, ...series.map((s) => s.name)],
    groups.map((g) => [g.fullLabel, ...g.values.map(money)])));
}

/** Lines by day of the month. The first series is drawn on top and labelled at its end. */
export function lineChart({ series, label }) {
  const days = Math.max(...series.map((s) => s.values.length));
  const at = (s, day) => s.values[day - 1];
  const chart = responsive((box, width) => {
    const height = 240;
    const scale = niceScale(Math.max(...series.flatMap((s) => s.values)));
    const base = height - MARGIN.bottom;
    const right = width - MARGIN.right - 8;
    const x = (day) => MARGIN.left + 8 + ((day - 1) / (days - 1)) * (right - MARGIN.left - 8);
    const y = (v) => base - (v / scale.top) * (base - MARGIN.top);
    const root = svg('svg', { height, viewBox: `0 0 ${width} ${height}` });
    axis(root, scale, width, y);
    for (const day of [1, 8, 15, 22, 29].filter((d) => d <= days)) {
      root.append(svg('text', { x: x(day), y: height - 6, 'text-anchor': 'middle' }, String(day)));
    }
    const crosshair = svg('line', { class: 'crosshair', y1: MARGIN.top, y2: base, visibility: 'hidden' });
    root.append(crosshair);

    for (const s of [...series].reverse()) {
      if (!s.values.length) continue;
      root.append(svg('path', {
        d: s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i + 1)} ${y(v)}`).join(''),
        style: { fill: 'none', stroke: s.color, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' },
      }), svg('circle', {
        cx: x(s.values.length), cy: y(s.values.at(-1)), r: 5,
        style: { fill: s.color, stroke: 'var(--surface)', strokeWidth: 2 },
      }));
    }
    const lead = series[0];
    if (lead.values.length) {
      const last = lead.values.length;
      const nearLeft = x(last) < MARGIN.left + 80;
      root.append(svg('text', {
        class: 'end', x: nearLeft ? x(last) + 10 : x(last) - 8, y: Math.max(12, y(lead.values.at(-1)) - 10),
        'text-anchor': nearLeft ? 'start' : 'end',
      }, wholeMoney(lead.values.at(-1))));
    }

    box.append(root);
    const tip = tooltip(box);
    let day = lead.values.length || days;
    const show = (next) => {
      day = Math.max(1, Math.min(days, next));
      crosshair.setAttribute('x1', x(day));
      crosshair.setAttribute('x2', x(day));
      crosshair.setAttribute('visibility', 'visible');
      const rows = series.filter((s) => at(s, day) !== undefined)
        .map((s) => ({ color: s.color, name: s.name, value: money(at(s, day)) }));
      tip.show(x(day), `Day ${day}`, rows);
      plot.setAttribute('aria-valuenow', day);
      plot.setAttribute('aria-valuetext', `Day ${day}: ${rows.map((r) => `${r.name} ${r.value}`).join(', ')}`);
    };
    const hide = () => { tip.hide(); crosshair.setAttribute('visibility', 'hidden'); };
    const plot = svg('rect', {
      class: 'plot', x: MARGIN.left, y: MARGIN.top, width: width - MARGIN.left - MARGIN.right, height: base - MARGIN.top,
      style: { fill: 'transparent' },
      tabindex: 0, role: 'slider', 'aria-label': `${label}. Use the arrow keys to read each day.`,
      'aria-valuemin': 1, 'aria-valuemax': days, 'aria-valuenow': day,
      onpointermove: (e) => {
        const px = e.clientX - root.getBoundingClientRect().left;
        show(1 + Math.round(((px - MARGIN.left - 8) / (right - MARGIN.left - 8)) * (days - 1)));
      },
      onpointerleave: hide,
      onfocus: () => show(day),
      onblur: hide,
      onkeydown: (e) => {
        const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (step) { e.preventDefault(); show(day + step); }
      },
    });
    root.append(plot);
  });
  return h('div', {}, chart, dataTable(['Day', ...series.map((s) => s.name)],
    Array.from({ length: days }, (_, i) => [i + 1, ...series.map((s) => (at(s, i + 1) === undefined ? '–' : money(at(s, i + 1))))])));
}

/** Ranked bars with the name and amount always visible. */
export function rankedBars(items) {
  const max = Math.max(...items.map((i) => i.value));
  return h('ul', { class: 'bars' }, items.map((item) => h('li', {},
    h('span', { class: 'name' }, item.name),
    h('div', {}, h('div', { class: 'bar', style: { width: `${(item.value / max) * 100}%` } })),
    h('span', { class: 'num' }, money(item.value)),
    item.note && h('span', { class: 'sub' }, item.note))));
}
