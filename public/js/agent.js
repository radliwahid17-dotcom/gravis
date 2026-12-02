// Loop agen: tiap agen punya riwayat pesan sendiri, memanggil model, lalu menjalankan alat.
import { state, commit, nextId } from './state.js';
import { chat } from './api.js';
import { TOOL_DEFS, executeTool } from './tools.js';
import { releaseAll } from './locks.js';

const MAX_STEPS = 24;
const MAX_RESULT_CHARS = 8000;
const running = new Map();
// Nama bintang untuk agen, supaya gampang dibedakan di peta orbit.
const NAMES = ['Atlas', 'Vega', 'Lyra', 'Orion', 'Nova', 'Rigel', 'Altair', 'Sirius', 'Deneb', 'Mira', 'Castor', 'Pollux'];

const SYSTEM = `Kamu adalah agen pengembang di Gravis, platform pembuatan web. Kamu bekerja pada proyek web statis (HTML, CSS, JavaScript tanpa build) yang tersimpan sebagai file di browser pengguna.

Cara kerja:
1. Untuk tugas yang lebih dari perubahan kecil, mulai dengan create_artifact berjudul "Rencana" berisi langkah singkat.
2. Baca file yang relevan dengan list_files dan read_file sebelum mengubahnya. Gunakan edit_file untuk perubahan kecil dan write_file untuk file baru.
3. Beberapa agen lain bisa bekerja di proyek yang sama. Baca file tepat sebelum mengedit, dan jangan menghapus file yang bukan bagian tugasmu.
4. Setelah selesai menulis, jalankan check_preview. Kalau ada galat, perbaiki lalu periksa lagi.
5. Akhiri dengan create_artifact berjudul "Ringkasan" yang menjelaskan apa yang berubah dan apa yang belum beres, lalu balas singkat tanpa memanggil alat.

Jangan memuat library dari CDN kecuali pengguna memintanya. Balas dalam bahasa pengguna.`;

export const isRunning = (id) => running.has(id);
export const runningCount = () => running.size;

export function log(agent, kind, text) {
  agent.log.push({ t: Date.now(), kind, text: String(text).slice(0, 2000) });
  if (agent.log.length > 300) agent.log.splice(0, agent.log.length - 300);
  commit();
}

export function createAgent(task) {
  const n = state.agents.length + 1;
  const base = NAMES[(n - 1) % NAMES.length];
  const round = Math.ceil(n / NAMES.length);
  const agent = {
    id: nextId('agent'),
    name: round > 1 ? `${base} ${round}` : base,
    task: task.trim(),
    status: 'idle',
    messages: [{ role: 'user', content: task.trim() }],
    log: [],
    artifactIds: [],
    steps: 0,
    createdAt: Date.now(),
  };
  state.agents.push(agent);
  state.selectedAgent = agent.id;
  commit();
  return agent;
}

const shorten = (v, n = 160) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

function describeCall(name, input) {
  if (input?.path) return `${name} ${input.path}`;
  if (input?.title) return `${name} "${input.title}"`;
  return name;
}

// Bila agen berhenti di tengah pemanggilan alat, tutup dulu panggilan yang menggantung.
function repairDangling(agent) {
  const last = agent.messages[agent.messages.length - 1];
  if (last?.role !== 'assistant' || !Array.isArray(last.content)) return;
  const uses = last.content.filter((b) => b.type === 'tool_use');
  if (!uses.length) return;
  agent.messages.push({
    role: 'user',
    content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: 'Dihentikan sebelum dijalankan.', is_error: true })),
  });
}

export function followUp(agentId, text) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent || running.has(agentId) || !text.trim()) return;
  repairDangling(agent);
  agent.messages.push({ role: 'user', content: text.trim() });
  log(agent, 'user', text.trim());
  return runAgent(agentId);
}

export function stopAgent(agentId) {
  running.get(agentId)?.abort();
}

export async function runAgent(agentId) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent || running.has(agentId)) return;
  const ctrl = new AbortController();
  running.set(agentId, ctrl);
  agent.status = 'running';
  agent.error = null;
  commit();

  try {
    for (let step = 0; step < MAX_STEPS; step += 1) {
      if (ctrl.signal.aborted) throw new DOMException('Dihentikan', 'AbortError');
      const resp = await chat({ system: SYSTEM, messages: agent.messages, tools: TOOL_DEFS }, ctrl.signal);
      const blocks = (resp.content || []).filter((b) => b.type === 'text' || b.type === 'tool_use');
      agent.messages.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '(kosong)' }] });
      agent.steps += 1;

      for (const b of blocks) if (b.type === 'text' && b.text.trim()) log(agent, 'text', b.text);
      const uses = blocks.filter((b) => b.type === 'tool_use');
      if (!uses.length) {
        agent.status = 'done';
        commit();
        return;
      }

      const results = [];
      for (const u of uses) {
        if (ctrl.signal.aborted) throw new DOMException('Dihentikan', 'AbortError');
        log(agent, 'tool', describeCall(u.name, u.input));
        let r;
        try {
          r = await executeTool(u.name, u.input, {
            agentId,
            signal: ctrl.signal,
            onWait: (msg) => log(agent, 'system', msg),
          });
        } catch (e) {
          r = { content: `Alat gagal: ${e.message}`, isError: true };
        }
        const content = r.content.length > MAX_RESULT_CHARS ? `${r.content.slice(0, MAX_RESULT_CHARS)}\n…(dipotong)` : r.content;
        results.push({ type: 'tool_result', tool_use_id: u.id, content, is_error: Boolean(r.isError) });
        log(agent, r.isError ? 'error' : 'result', shorten(content));
      }
      agent.messages.push({ role: 'user', content: results });
      commit();
    }
    agent.status = 'done';
    log(agent, 'system', `Berhenti: mencapai batas ${MAX_STEPS} langkah.`);
  } catch (e) {
    if (e.name === 'AbortError') {
      agent.status = 'stopped';
      log(agent, 'system', 'Dihentikan oleh pengguna.');
    } else {
      agent.status = 'error';
      agent.error = e.message;
      log(agent, 'error', e.message);
    }
  } finally {
    running.delete(agentId);
    const freed = releaseAll(agentId);
    if (freed.length) log(agent, 'system', `File dilepas: ${freed.join(', ')}`);
    commit();
  }
}
