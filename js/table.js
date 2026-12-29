import { avatar, h, nameOf } from './ui.js';
import { t } from './i18n.js';

const NS = 'http://www.w3.org/2000/svg';
const POS = { 1: [50, 13], 2: [86, 50], 3: [50, 87], 4: [14, 50] };
const svg = (tag, a) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };

// The council seen from above. Each objection is a line from the member who raised it to the member who must answer:
// dashed while unsettled, solid once the objector accepts the answer.
export function councilTable({ members, objections = [], centre, sub, seatNote }) {
  const d = svg('svg', { viewBox: '0 0 1000 840', 'aria-hidden': 'true' });
  d.append(
    svg('ellipse', { class: 'felt', cx: 500, cy: 420, rx: 206, ry: 165 }),
    svg('ellipse', { class: 'seam', cx: 500, cy: 420, rx: 188, ry: 147 }),
  );
  const spot = { 1: [500, 270], 2: [690, 420], 3: [500, 570], 4: [310, 420] };
  const seatOf = (id) => members.find((m) => (m.member_id || m.id) === id);
  const pairs = {};
  for (const o of objections) {
    const a = seatOf(o.from_member_id); const b = seatOf(o.to_member_id);
    if (!a || !b) continue;
    const [x1, y1] = spot[a.seat]; const [xb, yb] = spot[b.seat];
    const key = `${a.seat}${b.seat}`; pairs[key] = (pairs[key] || 0) + 1;
    // Stop a little short of the seat, towards the speaker, so two objections to one member stay distinguishable.
    const reach = Math.hypot(xb - x1, yb - y1) || 1;
    const x2 = xb + ((x1 - xb) / reach) * 30; const y2 = yb + ((y1 - yb) / reach) * 30;
    const mx = (x1 + x2) / 2; const my = (y1 + y2) / 2;
    const bend = 34 + pairs[key] * 24;
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const cx = mx + (-(y2 - y1) / len) * bend; const cy = my + ((x2 - x1) / len) * bend;
    const settled = o.status === 'resolved';
    const p = svg('path', { class: `arc ${settled ? 'done' : 'open'}`, d: `M${x1} ${y1} Q${cx} ${cy} ${x2} ${y2}` });
    p.style.stroke = `var(--${a.role_key})`;
    const dot = svg('circle', { cx: x2, cy: y2, r: 9 }); dot.style.fill = `var(--${a.role_key})`;
    p.append(Object.assign(document.createElementNS(NS, 'title'), { textContent: `${t('obj.n', { n: o.number })}. ${nameOf(a)} ← ${nameOf(b)}: ${o.title}` }));
    d.append(p, dot);
  }
  const summary = objections.length ? t('table.arcs', { n: objections.length, open: objections.filter((o) => o.status !== 'resolved').length }) : '';
  return h('figure.council', { 'aria-label': `${t('table.label')} ${summary}` }, d,
    (centre || sub) && h('div.centre', centre && h('b', centre), sub && h('span', sub)),
    members.map((m) => {
      const n = seatNote?.(m) || {};
      const e = h('div.seat', { class: `s-${m.role_key} ${m.seat % 2 ? '' : 'flank'} ${n.away ? 'away' : ''} ${n.speaking ? 'speaking' : ''}` },
        h('span.disc', avatar(m)), h('b', nameOf(m)), n.text && h('small', n.text));
      e.style.left = `${POS[m.seat][0]}%`; e.style.top = `${POS[m.seat][1]}%`;
      return e;
    }));
}
