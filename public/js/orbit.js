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
const SPEED = (Math.PI * 2) / 60; // satu putaran per 60 detik di cincin dalam saat bekerja

const angles = new Map();
const seen = new Set();
let els = [];
let raf = 0;
let last = 0;
let sky = null;
let firstRender = true;
const launches = new Map(); // agentId -> waktu mulai meluncur dari matahari
const writes = new Map(); // agentId -> jumlah tulisan file yang sudah dilihat
let sparks = []; // percikan yang terbang dari satelit ke matahari saat agen menulis file
let sparkLayer = null;
const IDLE = 0.45; // satelit diam tetap melayang pelan
const LAUNCH_MS = 1100;
const SPARK_MS = 750;
const WRITE_TOOLS = /^(write_file|edit_file|delete_file) /;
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
function launchK(e, now) {
  const t0 = launches.get(e.id);
  if (t0 == null) return 1;
  const p = Math.min(1, (now - t0) / LAUNCH_MS);
  if (p >= 1) launches.delete(e.id);
  return 1 - Math.pow(1 - p, 3);
}

function place(e, now = performance.now()) {
  const k = launchK(e, now);
  let [x, y] = pt(e.ring, e.angle);
  x = CX + (x - CX) * k;
  y = CY + (y - CY) * k;
  e.x = x;
  e.y = y;
  const ry = RINGS[e.ring][1];
  const depth = (y - CY) / ry; // -1 belakang, 1 depan
  const dx = CX - x;
  const dy = CY - y;
  const len = Math.hypot(dx, dy) || 1;
  const st = e.btn.style;
  st.left = `${(x / W) * 100}%`;
  st.top = `${(y / H) * 100}%`;
  st.setProperty('--s', ((0.86 + 0.16 * (depth + 1) / 2) * (0.35 + 0.65 * k)).toFixed(3));
  st.setProperty('--lx', `${(50 + (dx / len) * 26).toFixed(1)}%`);
  st.setProperty('--ly', `${(50 + (dy / len) * 26).toFixed(1)}%`);
  st.zIndex = String(depth > 0 ? 5 : 3);
  e.btn.classList.toggle('back', depth < -0.2);
  // Label selalu menghadap ke dalam supaya tidak keluar dari peta.
  e.btn.classList.toggle('right', x > CX);
  if (e.arc) {
    e.arc.setAttribute('d', arcPath(e.ring, e.angle, e.len));
    e.arc.style.opacity = k < 1 ? '0' : '';
  }
  e.btn.classList.toggle('launching', k < 1);
}

function drawSparks(now) {
  if (!sparkLayer) return;
  sparks = sparks.filter((sp) => now - sp.t0 < SPARK_MS);
  for (const sp of sparks) {
    const src = els.find((e) => e.id === sp.id);
    if (!src) continue;
    const p = Math.max(0, (now - sp.t0) / SPARK_MS);
    const q = p * p * (3 - 2 * p);
    // Lengkung kecil: titik kontrol digeser tegak lurus arah ke matahari.
    const mx = (src.x + CX) / 2 + (CY - src.y) * 0.25;
    const my = (src.y + CY) / 2 + (src.x - CX) * 0.25;
    const x = (1 - q) * (1 - q) * src.x + 2 * (1 - q) * q * mx + q * q * CX;
    const y = (1 - q) * (1 - q) * src.y + 2 * (1 - q) * q * my + q * q * CY;
    sp.el.setAttribute('cx', x.toFixed(1));
    sp.el.setAttribute('cy', y.toFixed(1));
    sp.el.setAttribute('opacity', String(p < 0.85 ? 1 : (1 - p) / 0.15));
    if (p >= 0.92 && !sp.hit) {
      sp.hit = true;
      sky?.flare();
    }
  }
  for (const el of [...sparkLayer.children]) if (!sparks.some((sp) => sp.el === el)) el.remove();
}

function tick(t) {
  const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
  last = t;
  for (const e of els) {
    if (!e.waiting) e.angle += ((e.moving ? 1 : IDLE) * SPEED * dt) / (1 + e.ring * 0.6);
    angles.set(e.id, e.angle);
    place(e, t);
  }
  drawSparks(t);
  raf = (els.length || sparks.length) && !document.hidden ? requestAnimationFrame(tick) : 0;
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
      <g class="sparks"></g>
    </svg>
    <p class="sun-label"></p>
    <div class="sats"></div>
    <div class="fx" aria-hidden="true"></div>`;
  sky = createSky(root.querySelector('.sky'));
  sparkLayer = root.querySelector('.sparks');
  root.classList.toggle('no-gl', !sky);
}

// Ledakan kecil di sekitar satelit saat agen selesai.
export function celebrate(root, id, color) {
  const e = els.find((x) => x.id === id);
  const fx = root.querySelector('.fx');
  if (!e || !fx || reduced.matches) return;
  const b = document.createElement('span');
  b.className = 'burst';
  b.style.left = `${(e.x / W) * 100}%`;
  b.style.top = `${(e.y / H) * 100}%`;
  b.style.setProperty('--c', color);
  b.innerHTML = '<i></i>'.repeat(10);
  [...b.children].forEach((d, i) => d.style.setProperty('--a', `${i * 36}deg`));
  fx.appendChild(b);
  sky?.flare();
  setTimeout(() => b.remove(), 1100);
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
      return `<button class="sat${s.running ? ' running' : ''}${s.waiting ? ' waiting' : ''}${lit ? '' : ' dim'}${s.a.id === selected ? ' on' : ''}"
          data-action="select-agent" data-id="${s.a.id}" data-sat="${s.a.id}" style="--c:${s.c.bg};--ink:${s.c.ink}"
          aria-label="${esc(s.a.name)}, ${esc(s.act)}" aria-current="${s.a.id === selected}">
          <span class="ball"><span class="ball-txt">${esc(initials(s.a))}</span></span>
          <span class="tag"><span class="tag-name">${esc(s.a.name)}</span><span class="tag-act">${esc(s.act)}</span></span>
        </button>`;
    })
    .join('');

  const now = performance.now();
  for (const s of sats) {
    if (!seen.has(s.a.id) && !firstRender) launches.set(s.a.id, now);
    seen.add(s.a.id);
    const n = s.a.log.filter((l) => l.kind === 'tool' && WRITE_TOOLS.test(l.text)).length;
    const before = writes.get(s.a.id);
    if (before != null && n > before && !reduced.matches) {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      el.setAttribute('r', '3.2');
      el.setAttribute('class', 'spark');
      el.setAttribute('fill', s.c.bg);
      el.style.setProperty('--c', s.c.bg);
      sparkLayer.appendChild(el);
      sparks.push({ id: s.a.id, t0: now, el });
    }
    writes.set(s.a.id, n);
  }
  firstRender = false;
  els = sats.map((s) => ({
    id: s.a.id,
    ring: s.ring,
    angle: angles.get(s.a.id),
    moving: s.running && !s.waiting,
    waiting: s.waiting,
    len: Math.min(1.3, 0.35 + 0.25 * s.files.length),
    btn: root.querySelector(`[data-sat="${s.a.id}"]`),
    arc: root.querySelector(`[data-arc="${s.a.id}"]`),
  }));
  els.forEach((e) => place(e, now));
  if (els.length) startLoop();
}
