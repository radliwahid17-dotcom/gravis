// Alat yang bisa dipanggil agen. Semua beroperasi pada file proyek di browser.
import { state, commit, nextId } from './state.js';
import { buildPreviewHtml } from './preview.js';
import { runCode, runInSandbox } from './sandbox.js';
import { acquire, ownerOf, forget } from './locks.js';

export const TOOL_DEFS = [
  {
    name: 'list_files',
    description: 'Daftar semua file di proyek beserta ukurannya.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_file',
    description: 'Baca isi satu file.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'write_file',
    description: 'Buat file baru atau timpa seluruh isi file. Gunakan path datar seperti index.html atau js/app.js.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Ganti satu potongan teks yang unik di file. old_string harus muncul tepat satu kali.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'delete_file',
    description: 'Hapus satu file.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'run_js',
    description:
      'Jalankan JavaScript di sandbox browser (tanpa akses ke file proyek). Bisa memakai await dan return. Mengembalikan console.log dan galat.',
    input_schema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
  },
  {
    name: 'check_preview',
    description:
      'Muat index.html proyek di browser sandbox lalu laporkan galat JavaScript, log konsol, dan teks yang tampil. Pakai ini untuk memverifikasi hasil kerja.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'create_artifact',
    description: 'Simpan dokumen markdown (rencana, ringkasan, catatan) yang akan ditampilkan ke pengguna di Mission Control.',
    input_schema: {
      type: 'object',
      properties: { title: { type: 'string' }, content: { type: 'string' } },
      required: ['title', 'content'],
    },
  },
];

const normPath = (p) => String(p || '').trim().replace(/^\.?\//, '');
const validPath = (p) => /^[\w.\- ]+(\/[\w.\- ]+)*$/.test(p) && !p.split('/').includes('..') && p.length <= 120;
const ok = (content) => ({ content });
const fail = (content) => ({ content, isError: true });
const agentName = (id) => state.agents.find((a) => a.id === id)?.name || id;

// Mengklaim file untuk agen ini. Agen lain menunggu sampai pemegangnya berhenti.
// Pengguna yang mengetik di editor tidak ikut antre.
async function claim(path, ctx) {
  if (!ctx.agentId) return null;
  const holder = ownerOf(path);
  if (holder && holder !== ctx.agentId) ctx.onWait?.(`menunggu ${path}, sedang dipegang ${agentName(holder)}`);
  const got = await acquire(path, ctx.agentId, { signal: ctx.signal, timeout: ctx.lockTimeout ?? 30000 });
  if (got) return null;
  const who = ownerOf(path);
  return fail(
    `File ${path} masih dipegang ${who ? agentName(who) : 'agen lain'} dan belum bebas. Kerjakan bagian lain dulu, atau pakai file terpisah.`,
  );
}

export async function executeTool(name, input = {}, ctx = {}) {
  const { files } = state;
  switch (name) {
    case 'list_files': {
      const rows = Object.entries(files).map(([p, c]) => `${p} (${c.length} karakter)`);
      return ok(rows.length ? rows.join('\n') : '(proyek kosong)');
    }
    case 'read_file': {
      const p = normPath(input.path);
      if (!(p in files)) return fail(`File tidak ada: ${p}`);
      const holder = ownerOf(p);
      const note = holder && holder !== ctx.agentId ? `(catatan: ${agentName(holder)} sedang menggarap file ini)\n` : '';
      return ok(note + files[p]);
    }
    case 'write_file': {
      const p = normPath(input.path);
      if (!validPath(p)) return fail(`Path tidak valid: ${p}`);
      if (typeof input.content !== 'string') return fail('content harus berupa teks');
      const blocked = await claim(p, ctx);
      if (blocked) return blocked;
      const existed = p in files;
      files[p] = input.content;
      if (!state.openFile) state.openFile = p;
      commit();
      return ok(`${existed ? 'Menimpa' : 'Membuat'} ${p} (${input.content.length} karakter)`);
    }
    case 'edit_file': {
      const p = normPath(input.path);
      if (!(p in files)) return fail(`File tidak ada: ${p}`);
      const { old_string: oldS, new_string: newS } = input;
      if (typeof oldS !== 'string' || !oldS) return fail('old_string kosong');
      const blocked = await claim(p, ctx);
      if (blocked) return blocked;
      if (!(p in files)) return fail(`File ${p} sudah dihapus agen lain.`);
      const count = files[p].split(oldS).length - 1;
      if (count === 0) return fail('old_string tidak ditemukan. Baca file lagi lalu salin teks persis.');
      if (count > 1) return fail(`old_string muncul ${count} kali. Tambahkan konteks agar unik.`);
      files[p] = files[p].replace(oldS, () => String(newS ?? ''));
      commit();
      return ok(`Mengedit ${p}`);
    }
    case 'delete_file': {
      const p = normPath(input.path);
      if (!(p in files)) return fail(`File tidak ada: ${p}`);
      const blocked = await claim(p, ctx);
      if (blocked) return blocked;
      delete files[p];
      forget(p);
      if (state.openFile === p) state.openFile = Object.keys(files)[0] || null;
      commit();
      return ok(`Menghapus ${p}`);
    }
    case 'run_js': {
      const r = await runCode(input.code || '');
      return ok(formatRun(r));
    }
    case 'check_preview': {
      if (!('index.html' in files)) return fail('index.html belum ada');
      const r = await runInSandbox((bridge) => buildPreviewHtml(files, { bridge }), { timeout: 6000, settle: 700 });
      const head = r.errors.length ? `${r.errors.length} galat ditemukan.` : 'Tidak ada galat JavaScript.';
      return { content: `${head}\n${formatRun(r)}\nTeks tampil: ${r.text.slice(0, 600) || '(kosong)'}\nJumlah elemen: ${r.elements}`, isError: r.errors.length > 0 };
    }
    case 'create_artifact': {
      const title = String(input.title || 'Tanpa judul').slice(0, 80);
      const art = { id: nextId('art'), agentId: ctx.agentId || null, title, content: String(input.content || ''), at: Date.now() };
      state.artifacts.push(art);
      const agent = state.agents.find((a) => a.id === ctx.agentId);
      if (agent) agent.artifactIds.push(art.id);
      commit();
      return ok(`Artifact tersimpan: ${title}`);
    }
    default:
      return fail(`Alat tidak dikenal: ${name}`);
  }
}

function formatRun(r) {
  const lines = [];
  if (r.logs.length) lines.push('Konsol:', ...r.logs.slice(0, 40));
  if (r.errors.length) lines.push('Galat:', ...r.errors.slice(0, 20));
  if (r.timedOut) lines.push('(waktu habis sebelum selesai)');
  return lines.join('\n') || '(tidak ada keluaran)';
}
