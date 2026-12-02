import { state, subscribe, commit, snapshot, restore, resetProject, getSaveError } from './state.js';
import { buildPreviewHtml } from './preview.js';
import { createAgent, runAgent, followUp, stopAgent, isRunning, runningCount } from './agent.js';
import { getConfig, pushProject, pullProject } from './api.js';
import { onChange as onLockChange } from './locks.js';
import { md, esc } from './md.js';
import { renderOrbit, celebrate, colorOf, initials, activity, humanTool } from './orbit.js';
import { makeZip } from './zip.js';

const $ = (id) => document.getElementById(id);
const STATUS_LABEL = { idle: 'siap', running: 'berjalan', done: 'selesai', error: 'galat', stopped: 'berhenti' };
const MODEL_HINTS = {
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  openai: [],
  openrouter: [],
  mock: [],
};

let view = 'mission';
let device = 'laptop';
let config = { passcodeRequired: false, serverProviders: [], sync: false };
let lastPreview = '';
let previewTimer = null;
let queued = false;
let artifactOpen = null;
const logSeen = new Map();
const lastStatus = new Map();

function toast(agent, kind) {
  const c = colorOf(agent, state.agents);
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.style.setProperty('--c', c.bg);
  el.innerHTML = `<span class="t-ball" aria-hidden="true"></span>
    <p>${kind === 'done' ? `<b>${esc(agent.name)}</b> kelar. Hasilnya udah siap dicek.` : `<b>${esc(agent.name)}</b> kena galat. Cek lognya, ya.`}</p>
    <button data-action="toast-open" data-id="${agent.id}" data-kind="${kind}">${kind === 'done' ? 'Lihat hasil' : 'Lihat log'}</button>
    <button class="t-x" data-action="toast-close" aria-label="Tutup">&times;</button>`;
  $('toasts').appendChild(el);
  while ($('toasts').children.length > 3) $('toasts').firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 6500);
}

// Notifikasi dan perayaan saat status agen berubah dari bekerja ke selesai atau galat.
function watchStatus() {
  for (const a of state.agents) {
    const live = isRunning(a.id) ? 'running' : a.status;
    const prev = lastStatus.get(a.id);
    lastStatus.set(a.id, live);
    if (prev !== 'running' || live === 'running') continue;
    if (live === 'done') {
      toast(a, 'done');
      if (view === 'mission') celebrate($('orbit'), a.id, colorOf(a, state.agents).bg);
    } else if (live === 'error') toast(a, 'error');
  }
}
let lastDetail = null;
const phone = matchMedia('(max-width: 760px)');
const setPlaceholder = () => {
  $('task').placeholder = phone.matches ? 'Mau bikin apa?' : 'Mau bikin apa? mis. “landing page kopi dengan mode gelap”';
};
phone.addEventListener('change', setPlaceholder);
setPlaceholder();

function setView(v) {
  const prev = view;
  view = v;
  const editorish = v === 'editor' || v === 'preview';
  document.body.dataset.view = v;
  $('view-editor').hidden = !editorish;
  $('view-mission').hidden = editorish;
  document.querySelectorAll('.tab').forEach((b) => {
    const on = b.dataset.view === v || (v === 'preview' && b.dataset.view === 'editor' && b.closest('.seg'));
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const shown = editorish ? $('view-editor') : $('view-mission');
  if (prev !== v && !(prev !== 'mission' && editorish)) {
    shown.classList.remove('enter');
    void shown.offsetWidth;
    shown.classList.add('enter');
  }
  render();
}

const agentOf = (id) => state.agents.find((a) => a.id === id);

/* ---------- Editor ---------- */
function ownerChip(id) {
  const a = agentOf(id);
  if (!a) return '';
  const c = colorOf(a, state.agents);
  return `<span class="chip" style="background:${c.bg};color:${c.ink}">${esc(a.name)}</span>`;
}

function renderFiles() {
  const names = Object.keys(state.files).sort();
  const locks = state.locks || {};
  $('files-title').textContent = state.settings.projectId || 'File';
  $('file-list').innerHTML = names
    .map(
      (n) => `<li class="${n === state.openFile ? 'on' : ''}">
        <button class="name" data-action="open-file" data-path="${esc(n)}"><span class="fname">${esc(n)}</span>${locks[n] ? ownerChip(locks[n]) : ''}</button>
        <button class="del" data-action="delete-file" data-path="${esc(n)}" aria-label="Hapus ${esc(n)}">&times;</button>
      </li>`,
    )
    .join('');
}

function renderCode() {
  const code = $('code');
  const name = state.openFile;
  $('file-title').textContent = name || 'Tidak ada file';
  code.disabled = !name;
  const value = name ? state.files[name] ?? '' : '';
  if (code.value !== value && document.activeElement !== code) {
    const holder0 = agentOf((state.locks || {})[name]);
    if (holder0 && code.dataset.file === name) {
      const box = code.closest('.code');
      box.style.setProperty('--flash', colorOf(holder0, state.agents).bg);
      box.classList.add('flash');
      clearTimeout(box._t);
      box._t = setTimeout(() => box.classList.remove('flash'), 700);
    }
    code.value = value;
  }
  if (code.dataset.file !== (name || '')) {
    code.value = value;
    code.dataset.file = name || '';
  }
  updateGutter();
  const holder = name && agentOf((state.locks || {})[name]);
  $('file-held').textContent = holder ? `${holder.name} sedang memegang file ini` : '';
  $('file-held').style.color = holder ? colorOf(holder, state.agents).bg : '';
  const err = getSaveError();
  $('save-note').textContent = err ? 'Gagal menyimpan lokal' : '';
}

function updateGutter() {
  const lines = $('code').value.split('\n').length;
  const g = $('gutter');
  if (g.dataset.lines !== String(lines)) {
    g.dataset.lines = String(lines);
    g.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
  }
  g.scrollTop = $('code').scrollTop;
}

function schedulePreview(force = false) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(
    () => {
      const html = buildPreviewHtml(state.files);
      if (!force && html === lastPreview) return;
      lastPreview = html;
      const f = $('preview-frame');
      f.classList.add('loading');
      f.onload = () => f.classList.remove('loading');
      f.srcdoc = html;
    },
    force ? 0 : 500,
  );
}

/* ---------- Panduan ---------- */
const EXAMPLES = ['Buat landing page kopi dengan mode gelap', 'Buat kalkulator tip sederhana', 'Buat halaman portofolio dengan tiga bagian'];
const STEPS = [
  ['Tulis tugas', 'Ketik mau bikin apa di kolom perintah, terus tekan <b>Luncurkan</b>. Dari mana aja, tekan <kbd>Ctrl K</kbd> buat langsung ngetik.'],
  ['Agen masuk orbit', 'Tiap agen jadi satelit yang keluar dari proyekmu. Yang muter cepat lagi kerja, garis berwarna di orbitnya = file yang lagi dia pegang, dan percikan cahaya = dia baru nulis file. Banyak agen bisa kerja barengan tanpa saling timpa.'],
  ['Pantau dan arahkan', 'Klik satelit buat lihat dia lagi ngapain, langkah demi langkah. Kirim pesan buat ngarahin, atau tekan <b>Hentikan</b> kalau melenceng.'],
  ['Cek hasilnya', 'Buka <b>Editor</b> buat lihat kode dan pratinjau, edit sendiri kapan aja, atau unduh proyeknya sebagai .zip.'],
];

function guideHtml({ inPanel }) {
  const n = state.agents.length;
  const current = !n ? 0 : 2;
  const mock = state.settings.provider === 'mock';
  return `
    <div class="guide">
      <h2>Cara kerja Gravis</h2>
      <p class="muted">Kamu kasih tugas, agen AI yang ngerjain, kamu tinggal mantau dan ngarahin.</p>
      <ol class="steps">
        ${STEPS.map(
          ([t, d], i) => `<li class="step${inPanel && i === current ? ' current' : ''}${inPanel && i < current ? ' done' : ''}">
            <span class="step-n" aria-hidden="true">${inPanel && i < current ? '&#10003;' : i + 1}</span>
            <div><p class="step-t">${t}</p><p class="step-d">${d}</p></div>
          </li>`,
        ).join('')}
      </ol>
      ${
        !mock && config.passcodeRequired && !state.settings.passcode
          ? `<div class="note"><p>Server Gravis ini dikunci <b>passcode</b>. Isi <b>Passcode server</b> di Pengaturan (sama dengan <code>APP_PASSCODE</code> di Vercel) supaya agen bisa jalan.</p><button data-action="open-settings" class="ghost">Buka Pengaturan</button></div>`
          : ''
      }
      ${
        mock
          ? `<div class="note"><p>Sekarang masih pakai <b>agen tiruan</b>: halamannya beneran jadi dan bisa dipakai, tapi isinya contoh. Sambungin AI sungguhan di Pengaturan buat hasil yang pas sama tugasmu.</p><button data-action="open-settings" class="ghost">Buka Pengaturan</button></div>`
          : ''
      }
      ${
        inPanel && !n
          ? `<p class="ex-label">Coba salah satu:</p><div class="examples">${EXAMPLES.map((e) => `<button class="pill-btn" data-action="example" data-task="${esc(e)}">${esc(e)}</button>`).join('')}</div>`
          : ''
      }
      ${inPanel && n ? '<p class="muted pick">Klik satelit mana aja buat lihat dia lagi ngapain.</p>' : ''}
    </div>`;
}

/* ---------- Mission control ---------- */
function flightItems(agent) {
  const items = [];
  for (const l of agent.log) {
    const prev = items[items.length - 1];
    if (l.kind === 'tool') items.push({ kind: 'tool', title: humanTool(l.text), sub: l.text });
    else if ((l.kind === 'result' || l.kind === 'error') && prev?.kind === 'tool' && !prev.done) {
      prev.done = true;
      if (l.kind === 'error') prev.kind = 'error';
      const first = l.text.split('\n').find((x) => x.trim()) || '';
      prev.sub += ` · ${first.length > 120 ? `${first.slice(0, 120)}…` : first}`;
    } else if (l.kind === 'text') items.push({ kind: 'text', title: l.text });
    else if (l.kind === 'user') items.push({ kind: 'user', title: l.text, sub: 'Pesan dari kamu' });
    else if (l.kind === 'error') items.push({ kind: 'error', title: l.text });
    else items.push({ kind: 'system', title: l.text });
  }
  return items;
}

function renderAgents() {
  const agents = state.agents;
  const locks = state.locks || {};
  const run = agents.filter((a) => isRunning(a.id));
  const waiting = run.filter((a) => activity(a, true).startsWith('menunggu')).length;
  $('project-name').textContent = state.settings.projectId || 'proyek-1';
  $('orbit-sum').textContent = agents.length
    ? `${run.length} bekerja · ${agents.length} agen di orbit${waiting ? ` · ${waiting} menunggu file` : ''}`
    : 'Belum ada agen. Kirim satu, langsung gas.';

  const focused = document.activeElement?.dataset?.sat;
  renderOrbit($('orbit'), {
    agents,
    locks,
    selected: state.selectedAgent,
    isRunning,
    fileCount: Object.keys(state.files).length,
  });
  if (focused) $('orbit').querySelector(`[data-sat="${focused}"]`)?.focus();

  const steps = agents.reduce((n, a) => n + a.steps, 0);
  const errs = agents.filter((a) => a.status === 'error').length;
  $('stats').innerHTML = agents.length
    ? `<span><strong>${run.length}</strong> bekerja</span><span><strong>${steps}</strong> langkah</span><span><strong>${state.artifacts.length}</strong> artifact</span>${errs ? `<span class="bad"><strong>${errs}</strong> galat</span>` : ''}`
    : '';

  $('agent-list').innerHTML = [...agents]
    .reverse()
    .map((a) => {
      const c = colorOf(a, agents);
      const live = isRunning(a.id);
      return `<button class="agent${live ? ' running' : ''}" data-action="select-agent" data-id="${a.id}" aria-current="${a.id === state.selectedAgent}">
        <span class="av" style="background:${c.bg};color:${c.ink}">${esc(initials(a))}</span>
        <span class="ag-txt"><span class="ag-name">${esc(a.name)}</span><span class="ag-task">${esc(a.task)}</span></span>
        <span class="ag-meta">${esc(activity(a, live))}</span>
      </button>`;
    })
    .join('');

  const agent = agentOf(state.selectedAgent);
  $('agent-detail').hidden = !agent;
  $('empty-detail').hidden = Boolean(agent);
  if (!agent) {
    const html = guideHtml({ inPanel: true });
    if ($('empty-detail').dataset.html !== html) {
      const again = Boolean($('empty-detail').dataset.html);
      $('empty-detail').dataset.html = html;
      $('empty-detail').innerHTML = html;
      if (again) $('empty-detail').firstElementChild.classList.add('still');
    }
    lastDetail = null;
    return;
  }
  if (lastDetail !== agent.id) {
    lastDetail = agent.id;
    $('agent-detail').classList.remove('enter');
    void $('agent-detail').offsetWidth;
    $('agent-detail').classList.add('enter');
  }

  const live = isRunning(agent.id);
  const c = colorOf(agent, agents);
  $('d-name').textContent = agent.name;
  $('d-status').textContent = live ? activity(agent, true) : STATUS_LABEL[agent.status] || agent.status;
  $('d-status').className = `status ${live ? 'running' : agent.status}`;
  $('d-status').style.setProperty('--c', c.bg);
  $('d-task').textContent = agent.task;
  $('d-actions').innerHTML = live
    ? '<button data-action="stop-agent" class="ghost">Hentikan</button>'
    : '<button data-action="rerun-agent" class="ghost">Jalankan lagi</button>';
  $('followup').disabled = live;
  $('followup').placeholder = live ? `${agent.name} sedang bekerja…` : `Arahkan ${agent.name}, mis. “pakai foto biji kopi di hero”`;

  const held = Object.entries(locks).filter(([, id]) => id === agent.id).map(([p]) => p);
  $('d-held').hidden = !held.length;
  $('d-held').innerHTML = held.length ? `Memegang <code>${held.map(esc).join('</code> <code>')}</code>` : '';

  const arts = agent.artifactIds.map((id) => state.artifacts.find((x) => x.id === id)).filter(Boolean);
  $('d-artifacts').innerHTML = arts
    .map((a) => `<button class="pill-btn" data-action="open-artifact" data-id="${a.id}" aria-pressed="${a.id === artifactOpen}">${esc(a.title)}</button>`)
    .join('');
  const art = arts.find((a) => a.id === artifactOpen);
  $('d-artifact-view').hidden = !art;
  if (art) $('d-artifact-view').innerHTML = md(art.content);

  const logEl = $('d-log');
  const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 60;
  const items = flightItems(agent);
  const seenCount = logSeen.get(agent.id) ?? items.length;
  logSeen.set(agent.id, items.length);
  logEl.innerHTML = items.length
    ? items
        .map((it, i) => {
          const now = live && i === items.length - 1;
          return `<li class="fl ${it.kind}${now ? ' now' : ''}${i >= seenCount ? ' new' : ''}" style="--c:${c.bg}">
            <span class="fl-dot" aria-hidden="true"></span>
            <div class="fl-body"><p class="fl-title">${esc(it.title)}</p>${it.sub ? `<p class="fl-sub">${esc(it.sub)}</p>` : ''}${
              it.kind === 'error' && i === items.length - 1 && /passcode|kunci API|nama model/i.test(it.title)
                ? '<button data-action="open-settings" class="ghost fl-fix">Buka Pengaturan</button>'
                : ''
            }</div>
          </li>`;
        })
        .join('')
    : `<li class="fl system"><span class="fl-dot" aria-hidden="true"></span><div class="fl-body"><p class="fl-title">${live ? 'Bersiap…' : 'Belum ada langkah.'}</p></div></li>`;
  if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
}

/* ---------- Header & settings ---------- */
function renderTop() {
  const n = runningCount();
  $('run-badge').hidden = n === 0;
  $('run-badge').textContent = n;
  const s = state.settings;
  const mock = s.provider === 'mock';
  $('provider-pill').innerHTML = `<span class="pdot${mock ? ' off' : ''}" aria-hidden="true"></span>${esc(mock ? 'Mode tiruan' : s.model || s.provider)}`;
  $('provider-pill').title = mock ? 'Agen tiruan, tanpa model sungguhan. Ganti di Pengaturan.' : `${s.provider}${s.model ? ` · ${s.model}` : ''}`;
}

function render() {
  queued = false;
  watchStatus();
  renderTop();
  if (view !== 'mission') {
    renderFiles();
    renderCode();
    schedulePreview();
  } else {
    renderAgents();
  }
}

function requestRender() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(render);
}

function fillSettings() {
  const s = state.settings;
  $('s-provider').value = s.provider;
  $('s-model').value = s.model;
  $('s-key').value = s.apiKey;
  $('s-pass').value = s.passcode;
  $('s-project').value = s.projectId;
  updateModelHints();
  const parts = [];
  parts.push(config.passcodeRequired ? 'Server meminta passcode.' : 'Server tidak memakai passcode.');
  parts.push(config.serverProviders.length ? `Kunci server tersedia: ${config.serverProviders.join(', ')}.` : 'Tidak ada kunci server yang dipakai.');
  parts.push(config.sync ? 'Sinkronisasi cloud aktif.' : 'Sinkronisasi cloud belum aktif.');
  $('s-info').textContent = parts.join(' ');
  $('s-status').textContent = '';
}

function updateModelHints() {
  const p = $('s-provider').value;
  $('model-hints').innerHTML = (MODEL_HINTS[p] || []).map((m) => `<option value="${esc(m)}">`).join('');
  $('s-model').disabled = p === 'mock';
}

function readSettings() {
  const s = state.settings;
  s.provider = $('s-provider').value;
  s.model = $('s-model').value.trim();
  s.apiKey = $('s-key').value.trim();
  s.passcode = $('s-pass').value;
  s.projectId = $('s-project').value.trim() || 'proyek-1';
}

async function cloud(kind) {
  const status = $('s-status');
  readSettings();
  status.textContent = 'Memproses…';
  try {
    if (kind === 'push') {
      await pushProject(snapshot());
      status.textContent = 'Tersimpan di cloud.';
    } else {
      const row = await pullProject();
      if (!confirm('Timpa proyek di browser ini dengan versi cloud?')) {
        status.textContent = 'Dibatalkan.';
        return;
      }
      restore(row.data);
      status.textContent = `Dimuat (diperbarui ${new Date(row.updated_at).toLocaleString('id-ID')}).`;
    }
  } catch (e) {
    status.textContent = `Gagal: ${e.message}`;
  }
}

/* ---------- Events ---------- */
const actions = {
  view: (el) => setView(el.dataset.view),
  'open-settings': () => {
    if ($('guide').open) $('guide').close();
    fillSettings();
    $('settings').showModal();
  },
  'open-guide': () => {
    $('guide-body').innerHTML = guideHtml({ inPanel: false });
    $('guide').showModal();
  },
  example: (el) => {
    if (view !== 'mission') setView('mission');
    $('task').value = el.dataset.task;
    $('task').focus();
  },
  'open-file': (el) => {
    state.openFile = el.dataset.path;
    commit();
  },
  'new-file': () => {
    const name = (prompt('Nama file baru (mis. js/app.js):') || '').trim().replace(/^\.?\//, '');
    if (!name) return;
    if (!/^[\w.\- ]+(\/[\w.\- ]+)*$/.test(name) || name.split('/').includes('..')) return alert('Nama file tidak valid.');
    if (name in state.files) return alert('File sudah ada.');
    state.files[name] = '';
    state.openFile = name;
    commit();
  },
  'delete-file': (el) => {
    const p = el.dataset.path;
    if (!confirm(`Hapus ${p}?`)) return;
    delete state.files[p];
    if (state.openFile === p) state.openFile = Object.keys(state.files)[0] || null;
    commit();
  },
  'reload-preview': () => schedulePreview(true),
  'download-zip': () => {
    const blob = new Blob([makeZip(state.files)], { type: 'application/zip' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(state.settings.projectId || 'gravis').replace(/[^\w-]+/g, '-')}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
  // Pratinjau di tab baru tetap tersekat (iframe sandbox), jadi kode proyek tidak bisa membaca data Gravis.
  'open-tab': () => {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write('<!doctype html><meta charset="utf-8"><title>Pratinjau · Gravis</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style><iframe sandbox="allow-scripts allow-forms allow-modals"></iframe>');
    w.document.close();
    w.document.querySelector('iframe').srcdoc = buildPreviewHtml(state.files);
  },
  'toast-open': (el) => {
    state.selectedAgent = el.dataset.id;
    el.closest('.toast')?.remove();
    if (el.dataset.kind === 'done') setView(phone.matches ? 'preview' : 'editor');
    else setView('mission');
    commit();
  },
  'toast-close': (el) => el.closest('.toast')?.remove(),
  device: (el) => {
    device = el.dataset.device;
    $('preview-stage').dataset.device = device;
    document.querySelectorAll('[data-action="device"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.device === device)));
  },
  'select-agent': (el) => {
    state.selectedAgent = el.dataset.id;
    artifactOpen = null;
    commit();
    if (phone.matches) requestAnimationFrame(() => document.querySelector('.detail-col')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  },
  'open-artifact': (el) => {
    artifactOpen = artifactOpen === el.dataset.id ? null : el.dataset.id;
    render();
  },
  'stop-agent': () => stopAgent(state.selectedAgent),
  'rerun-agent': () => {
    const a = state.agents.find((x) => x.id === state.selectedAgent);
    if (a) followUp(a.id, 'Lanjutkan pekerjaanmu dari posisi terakhir dan selesaikan tugas.');
  },
  'cloud-push': () => cloud('push'),
  'cloud-pull': () => cloud('pull'),
  'reset-project': () => {
    if (confirm('Reset proyek? File, agen, dan artifact di browser ini akan hilang.')) {
      resetProject();
      $('s-status').textContent = 'Proyek direset.';
    }
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && actions[el.dataset.action]) actions[el.dataset.action](el);
});

$('code').addEventListener('input', (e) => {
  if (!state.openFile) return;
  state.files[state.openFile] = e.target.value;
  updateGutter();
  commit();
});
$('code').addEventListener('scroll', () => ($('gutter').scrollTop = $('code').scrollTop));
$('code').addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  e.preventDefault();
  const t = e.target;
  const { selectionStart: a, selectionEnd: b } = t;
  t.setRangeText('  ', a, b, 'end');
  t.dispatchEvent(new Event('input', { bubbles: true }));
});

$('launch-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const task = $('task').value.trim();
  if (!task) return;
  $('task').value = '';
  const agent = createAgent(task);
  const form = $('launch-form');
  form.classList.remove('sent');
  void form.offsetWidth;
  form.classList.add('sent');
  if (view !== 'mission') setView('mission');
  runAgent(agent.id);
});
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    if (getComputedStyle($('launch-form')).display === 'none') setView('mission');
    $('task').focus();
  }
});

$('d-task').addEventListener('click', () => $('d-task').classList.toggle('open'));
$('followup-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('followup').value.trim();
  if (!text || !state.selectedAgent) return;
  $('followup').value = '';
  followUp(state.selectedAgent, text);
});

$('s-provider').addEventListener('change', updateModelHints);
$('settings-form').addEventListener('submit', (e) => {
  if (e.submitter?.value === 'ok') {
    readSettings();
    commit();
  }
});

onLockChange((locks) => {
  state.locks = locks;
  commit();
});
subscribe(requestRender);
getConfig().then((c) => {
  config = c;
  requestRender();
});
setView('mission');
schedulePreview(true);
