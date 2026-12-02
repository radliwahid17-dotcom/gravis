// Status aplikasi: satu objek, langganan sederhana, simpan ke localStorage.
const KEY = 'gravis:v1';

const STARTER = {
  'index.html': `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <title>Proyek baru</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main>
    <h1>Halo dari Gravis</h1>
    <p>Edit file ini, atau luncurkan agen di Mission Control.</p>
    <button id="btn">Klik aku</button>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
  'style.css': `body { font-family: system-ui, sans-serif; margin: 0; display: grid; place-items: center; min-height: 100vh; background: #f4f1ea; color: #1d2330; }
main { max-width: 28rem; padding: 2rem; }
button { padding: .6rem 1rem; border: 0; border-radius: .5rem; background: #1d2330; color: #fff; cursor: pointer; }
`,
  'script.js': `document.getElementById('btn').addEventListener('click', () => {
  console.log('Tombol diklik');
});
`,
};

function fresh() {
  return {
    files: { ...STARTER },
    openFile: 'index.html',
    agents: [],
    artifacts: [],
    selectedAgent: null,
    selectedArtifact: null,
    settings: { provider: 'mock', model: '', apiKey: '', passcode: '', projectId: 'proyek-1' },
    locks: {},
    seq: 0,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const data = JSON.parse(raw);
    // Agen yang sedang berjalan saat halaman ditutup dianggap berhenti.
    for (const a of data.agents || []) if (a.status === 'running') a.status = 'stopped';
    // Kepemilikan file hanya berlaku selama agen berjalan, jadi tidak dibawa dari sesi lalu.
    return { ...fresh(), ...data, locks: {}, settings: { ...fresh().settings, ...(data.settings || {}) } };
  } catch {
    return fresh();
  }
}

export const state = load();

const subs = new Set();
let saveTimer = null;
let saveError = null;

export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function commit() {
  for (const fn of subs) fn(state);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

function save() {
  saveTimer = null;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    saveError = null;
  } catch (e) {
    saveError = e.message;
  }
}

export const getSaveError = () => saveError;

// Simpan langsung saat tab ditutup, disembunyikan, atau dimuat ulang supaya ketikan terakhir tidak hilang.
function flush() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  save();
}
if (typeof window !== 'undefined') {
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}

export function nextId(prefix) {
  state.seq += 1;
  return `${prefix}${state.seq}`;
}

export function snapshot() {
  const { files, agents, artifacts, seq } = state;
  return { files, agents, artifacts, seq };
}

export function restore(data) {
  state.files = data.files || {};
  state.agents = (data.agents || []).map((a) => (a.status === 'running' ? { ...a, status: 'stopped' } : a));
  state.artifacts = data.artifacts || [];
  state.seq = data.seq || 0;
  state.openFile = Object.keys(state.files)[0] || null;
  state.selectedAgent = null;
  state.selectedArtifact = null;
  commit();
}

export function resetProject() {
  const f = fresh();
  Object.assign(state, { files: f.files, openFile: f.openFile, agents: [], artifacts: [], selectedAgent: null, selectedArtifact: null, seq: 0 });
  commit();
}
