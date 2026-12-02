// Peta orbit: proyek jadi matahari di tengah, tiap agen jadi satelit di salah satu cincin.
// Satelit yang sedang bekerja bergerak pelan; garis terang di cincin = file yang dipegangnya.
import { esc } from './md.js';
import { createSky } from './sky.js';

const COLORS = ['#F2B441', '#7FB2FF', '#6FD39B', '#E88B6B', '#C4A2FF', '#5FD1C9'];
const INK = ['#1B1305', '#071426', '#06200F', '#2A0F06', '#1A0B33', '#04211F'];
const W = 640;
const H = 420;
const CX = W / 2;
const CY = H / 2;
const RINGS = [
  [125, 72],
  [212, 124],
  [292, 172],
];
const GOLDEN = 2.399963;
const SPEED = (Math.PI * 2) / 90; // satu putaran per 90 detik di cincin dalam

const angles = new Map();
const seen = new Set();
let els = [];
let raf = 0;
let last = 0;
let sky = null;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

export function colorOf(agent, agents) {
  const i = Math.max(0, agents.indexOf(agent));
  return { bg: COLORS[i % COLORS.length], ink: INK[i % INK.length] };
}

export function initials(agent) {
  const m = agent.name.match(/\d+/);
  return (agent.name[0] || 'A').toUpperCase() + (m ? m[0] : '');
}

const VERB = {
  write_file: 'menulis',
  edit_file: 'mengedit',
  read_file: 'membaca',
  delete_file: 'menghapus',
  list_files: 'melihat daftar file',
  run_js: 'menjalankan kode',
  check_preview: 'memeriksa pratinjau',
  create_artifact: 'menulis catatan',
};

export function humanTool(text) {
  const [name, ...rest] = text.split(' ');
  const verb = VERB[name];
  if (!verb) return text;
  const arg = rest.join(' ').replace(/^"|"$/g, '');
  return arg ? `${verb} ${arg}` : verb;
}

export function activity(agent, running) {
  if (!running) return { done: 'selesai', error: 'galat', stopped: 'berhenti', idle: 'siap' }[agent.status] || agent.status;
  for (let i = agent.log.length - 1; i >= 0; i -= 1) {
    const l = agent.log[i];
    if (l.kind === 'system' && l.text.startsWith('menunggu')) return l.text.split(',')[0];
    if (l.kind === 'tool') return humanTool(l.text);
    if (l.kind === 'text') return 'berpikir…';
  }
  return 'bersiap…';
}

const pt = (ring, a) => [CX + RINGS[ring][0] * Math.cos(a), CY + RINGS[ring][1] * Math.sin(a)];

function arcPath(ring, a, len) {
  const [x0, y0] = pt(ring, a - len);
  const [x1, y1] = pt(ring, a);
  const [rx, ry] = RINGS[ring];
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${rx} ${ry} 0 ${len > Math.PI ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

// Satelit di belakang matahari (atas) tampak lebih kecil dan redup; di depan (bawah) lebih besar.
// Sorot cahaya bola selalu menghadap matahari.
function place(e) {
  const [x, y] = pt(e.ring, e.angle);
  const ry = RINGS[e.ring][1];
  const depth = (y - CY) / ry; // -1 belakang, 1 depan
  const dx = CX - x;
  const dy = CY - y;
  const len = Math.hypot(dx, dy) || 1;
  const st = e.btn.style;
  st.left = `${(x / W) * 100}%`;
  st.top = `${(y / H) * 100}%`;
  st.setProperty('--s', (0.86 + 0.16 * (depth + 1) / 2).toFixed(3));
  st.setProperty('--lx', `${(50 + (dx / len) * 26).toFixed(1)}%`);
  st.setProperty('--ly', `${(50 + (dy / len) * 26).toFixed(1)}%`);
  st.zIndex = String(depth > 0 ? 5 : 3);
  e.btn.classList.toggle('back', depth < -0.2);
  e.btn.classList.toggle('left', x < CX - 40);
  if (e.arc) e.arc.setAttribute('d', arcPath(e.ring, e.angle, e.len));
}

function tick(t) {
  const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
  last = t;
  for (const e of els) {
    if (!e.moving) continue;
    e.angle += (SPEED * dt) / (1 + e.ring * 0.6);
    angles.set(e.id, e.angle);
    place(e);
  }
  raf = els.some((e) => e.moving) && !document.hidden ? requestAnimationFrame(tick) : 0;
}

function startLoop() {
  if (raf || reduced.matches) return;
  last = 0;
  raf = requestAnimationFrame(tick);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) startLoop();
});

const half = (rx, ry, front) =>
  front ? `M ${CX + rx} ${CY} A ${rx} ${ry} 0 0 1 ${CX - rx} ${CY}` : `M ${CX - rx} ${CY} A ${rx} ${ry} 0 0 1 ${CX + rx} ${CY}`;

function scaffold(root) {
  root.innerHTML = `
    <canvas class="sky" aria-hidden="true"></canvas>
    <div class="sun-fallback" aria-hidden="true"></div>
    <svg class="orbit-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      ${RINGS.map(([rx, ry], i) => `<path class="ring back${i === 2 ? ' outer' : ''}" d="${half(rx, ry, false)}"/><path class="ring front${i === 2 ? ' outer' : ''}" d="${half(rx, ry, true)}"/>`).join('')}
      <g class="arcs"></g>
    </svg>
    <p class="sun-label"></p>
    <div class="sats"></div>`;
  sky = createSky(root.querySelector('.sky'));
  root.classList.toggle('no-gl', !sky);
}

export function renderOrbit(root, { agents, locks, selected, isRunning, fileCount }) {
  if (!root.querySelector('.sats')) scaffold(root);
  const held = {};
  for (const [path, id] of Object.entries(locks || {})) (held[id] ||= []).push(path);
  const anyRunning = agents.some((a) => isRunning(a.id));
  sky?.setLive(anyRunning);
  root.classList.toggle('live', anyRunning);

  const sats = agents.map((a, i) => {
    const ring = i % RINGS.length;
    if (!angles.has(a.id)) angles.set(a.id, -Math.PI * 0.75 + i * GOLDEN);
    const running = isRunning(a.id);
    const act = activity(a, running);
    const waiting = running && act.startsWith('menunggu');
    return { a, ring, running, waiting, act, c: colorOf(a, agents), files: held[a.id] || [] };
  });

  root.querySelector('.arcs').innerHTML = sats
    .filter((s) => s.files.length)
    .map((s) => `<path class="arc" data-arc="${s.a.id}" stroke="${s.c.bg}" style="--c:${s.c.bg}"/>`)
    .join('');
  root.querySelector('.sun-label').textContent = `${fileCount} file${agents.length ? '' : ' · belum ada agen di orbit'}`;

  root.querySelector('.sats').innerHTML = sats
    .map((s) => {
      const lit = s.running || s.a.status === 'done';
      return `<button class="sat${s.running ? ' running' : ''}${s.waiting ? ' waiting' : ''}${lit ? '' : ' dim'}${s.a.id === selected ? ' on' : ''}${seen.has(s.a.id) ? '' : ' fresh'}"
          data-action="select-agent" data-id="${s.a.id}" data-sat="${s.a.id}" style="--c:${s.c.bg};--ink:${s.c.ink}"
          aria-label="${esc(s.a.name)}, ${esc(s.act)}" aria-current="${s.a.id === selected}">
          <span class="ball"><span class="ball-txt">${esc(initials(s.a))}</span></span>
          <span class="tag"><span class="tag-name">${esc(s.a.name)}</span><span class="tag-act">${esc(s.act)}</span></span>
        </button>`;
    })
    .join('');

  for (const s of sats) seen.add(s.a.id);
  els = sats.map((s) => ({
    id: s.a.id,
    ring: s.ring,
    angle: angles.get(s.a.id),
    moving: s.running && !s.waiting,
    len: Math.min(1.3, 0.35 + 0.25 * s.files.length),
    btn: root.querySelector(`[data-sat="${s.a.id}"]`),
    arc: root.querySelector(`[data-arc="${s.a.id}"]`),
  }));
  els.forEach(place);
  if (els.some((e) => e.moving)) startLoop();
}
