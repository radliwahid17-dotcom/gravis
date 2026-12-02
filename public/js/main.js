import { state, subscribe, commit, snapshot, restore, resetProject, getSaveError } from './state.js';
import { buildPreviewHtml } from './preview.js';
import { createAgent, runAgent, followUp, stopAgent, isRunning, runningCount } from './agent.js';
import { getConfig, pushProject, pullProject } from './api.js';
import { onChange as onLockChange } from './locks.js';
import { md, esc } from './md.js';

const $ = (id) => document.getElementById(id);
const STATUS_LABEL = { idle: 'siap', running: 'berjalan', done: 'selesai', error: 'galat', stopped: 'berhenti' };
const MODEL_HINTS = {
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  openai: [],
  openrouter: [],
  mock: [],
};

let view = 'editor';
let config = { passcodeRequired: false, serverProviders: [], sync: false };
let lastPreview = '';
let previewTimer = null;
let queued = false;
let artifactOpen = null;

function setView(v) {
  view = v;
  $('view-editor').hidden = v !== 'editor';
  $('view-mission').hidden = v !== 'mission';
  document.querySelectorAll('.tab').forEach((b) => {
    if (b.dataset.view === v) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  render();
}

/* ---------- Editor ---------- */
function renderFiles() {
  const names = Object.keys(state.files).sort();
  const owner = (n) => {
    const id = (state.locks || {})[n];
    return id ? state.agents.find((a) => a.id === id)?.name || id : null;
  };
  $('file-list').innerHTML = names
    .map(
      (n) => `<li class="${n === state.openFile ? 'on' : ''}">
        <button class="name" data-action="open-file" data-path="${esc(n)}" title="${owner(n) ? `${esc(n)} — dipegang ${esc(owner(n))}` : esc(n)}">${owner(n) ? '<span class="held-dot" aria-hidden="true"></span>' : ''}${esc(n)}</button>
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
  if (code.value !== value && document.activeElement !== code) code.value = value;
  if (code.dataset.file !== (name || '')) {
    code.value = value;
    code.dataset.file = name || '';
  }
  updateGutter();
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
      $('preview-frame').srcdoc = html;
    },
    force ? 0 : 500,
  );
}

/* ---------- Mission control ---------- */
function renderAgents() {
  const list = $('agent-list');
  if (!state.agents.length) {
    list.innerHTML = '<p class="muted">Belum ada agen.</p>';
  } else {
    list.innerHTML = [...state.agents]
      .reverse()
      .map(
        (a) => `<button class="agent" data-action="select-agent" data-id="${a.id}" aria-current="${a.id === state.selectedAgent}">
          <div class="row1"><span class="dot ${a.status}" aria-hidden="true"></span>${esc(a.name)}<span class="muted" style="font-weight:400;margin-left:auto">${STATUS_LABEL[a.status] || a.status}</span></div>
          <p class="task">${esc(a.task)}</p>
          <div class="meta">${a.steps} langkah &middot; ${a.artifactIds.length} artifact</div>
        </button>`,
      )
      .join('');
  }
  const agent = state.agents.find((a) => a.id === state.selectedAgent);
  $('agent-detail').hidden = !agent;
  $('empty-detail').hidden = Boolean(agent);
  if (!agent) return;

  $('d-name').textContent = `${agent.name} · ${STATUS_LABEL[agent.status] || agent.status}`;
  $('d-task').textContent = agent.task;
  const run = isRunning(agent.id);
  $('d-actions').innerHTML = run
    ? '<button data-action="stop-agent">Hentikan</button>'
    : '<button data-action="rerun-agent">Jalankan lagi</button>';
  $('followup').disabled = run;

  const held = Object.entries(state.locks || {}).filter(([, id]) => id === agent.id).map(([p]) => p);
  $('d-held').hidden = !held.length;
  $('d-held').textContent = held.length ? `Memegang: ${held.join(', ')}` : '';

  const arts = agent.artifactIds.map((id) => state.artifacts.find((x) => x.id === id)).filter(Boolean);
  $('d-artifacts').innerHTML = arts
    .map((a) => `<button data-action="open-artifact" data-id="${a.id}" aria-pressed="${a.id === artifactOpen}">${esc(a.title)}</button>`)
    .join('');
  const art = arts.find((a) => a.id === artifactOpen);
  $('d-artifact-view').hidden = !art;
  if (art) $('d-artifact-view').innerHTML = md(art.content);

  const logEl = $('d-log');
  const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  const label = { text: 'agen', tool: 'alat', result: 'hasil', error: 'galat', user: 'kamu', system: 'sistem' };
  logEl.innerHTML = agent.log
    .map((l) => `<div class="ln ${l.kind}"><span class="k">${label[l.kind] || l.kind}</span>${esc(l.text)}</div>`)
    .join('');
  if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
}

/* ---------- Header & settings ---------- */
function renderTop() {
  const n = runningCount();
  $('run-badge').hidden = n === 0;
  $('run-badge').textContent = n;
  const s = state.settings;
  $('provider-pill').textContent = s.provider === 'mock' ? 'Tiruan' : `${s.provider}${s.model ? ` · ${s.model}` : ''}`;
}

function render() {
  queued = false;
  renderTop();
  if (view === 'editor') {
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
    fillSettings();
    $('settings').showModal();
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
  'select-agent': (el) => {
    state.selectedAgent = el.dataset.id;
    artifactOpen = null;
    commit();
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
  runAgent(agent.id);
});
$('task').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('launch-form').requestSubmit();
});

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
getConfig().then((c) => (config = c));
setView('editor');
schedulePreview(true);
