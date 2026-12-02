// Adapter model: satu format pesan internal (gaya Anthropic) diterjemahkan ke tiap penyedia.
// Pesan: { role: 'user'|'assistant', content: string | Block[] }
// Block: {type:'text',text} | {type:'tool_use',id,name,input} | {type:'tool_result',tool_use_id,content,is_error}

const KEY_ENV = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

// Alamat dasar dikunci di server. Klien tidak boleh menentukan URL sendiri (mencegah SSRF).
const OPENAI_COMPAT_BASE = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
};

export const PROVIDERS = ['mock', ...Object.keys(KEY_ENV)];

export function serverProviders(env = process.env) {
  return Object.keys(KEY_ENV).filter((p) => env[KEY_ENV[p]]);
}

export function resolveKey(provider, userKey, env = process.env, allowServerKeys = false) {
  if (userKey) return userKey;
  return allowServerKeys ? env[KEY_ENV[provider]] || '' : '';
}

const asText = (c) => (typeof c === 'string' ? c : JSON.stringify(c ?? ''));
const textOf = (blocks) =>
  blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');

// Nilai pengganti resmi Gemini untuk riwayat yang tidak punya tanda tangan (mis. dari model lain).
const GEMINI_SKIP_SIGNATURE = 'skip_thought_signature_validator';

export function toOpenAIMessages(system, messages, provider = 'openai') {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content });
    } else if (m.role === 'assistant') {
      const text = textOf(m.content);
      const calls = m.content
        .filter((b) => b.type === 'tool_use')
        .map((b, i) => {
          const call = { id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } };
          if (b.extra_content) call.extra_content = b.extra_content;
          else if (provider === 'gemini' && i === 0) {
            call.extra_content = { google: { thought_signature: GEMINI_SKIP_SIGNATURE } };
          }
          return call;
        });
      const msg = { role: 'assistant', content: text || null };
      if (calls.length) msg.tool_calls = calls;
      out.push(msg);
    } else {
      for (const b of m.content.filter((x) => x.type === 'tool_result')) {
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: asText(b.content) });
      }
      const text = textOf(m.content);
      if (text) out.push({ role: 'user', content: text });
    }
  }
  return out;
}

export function fromOpenAIResponse(json) {
  const choice = json?.choices?.[0];
  if (!choice) throw Object.assign(new Error('Respons penyedia kosong'), { status: 502 });
  const msg = choice.message || {};
  const content = [];
  if (msg.content) content.push({ type: 'text', text: String(msg.content) });
  (msg.tool_calls || []).forEach((tc, i) => {
    let input = {};
    try {
      input = JSON.parse(tc.function?.arguments || '{}');
    } catch {
      input = {};
    }
    const block = { type: 'tool_use', id: tc.id || `call_${Date.now()}_${i}`, name: tc.function?.name, input };
    // Gemini menaruh thought_signature di extra_content; wajib dikirim balik pada giliran berikutnya.
    if (tc.extra_content) block.extra_content = tc.extra_content;
    content.push(block);
  });
  const hasTools = content.some((b) => b.type === 'tool_use');
  return {
    content,
    stop_reason: hasTools ? 'tool_use' : choice.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
    usage: json.usage || null,
  };
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504, 529]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Server penyedia kadang penuh (503/429). Coba ulang dengan jeda sebelum menyerah.
async function postJson(url, headers, body, fetchImpl, delays = [2000, 5000, 10000]) {
  for (let i = 0; ; i += 1) {
    try {
      return await postOnce(url, headers, body, fetchImpl);
    } catch (e) {
      if (!RETRY_STATUS.has(e.upstream) || i >= delays.length) throw e;
      await sleep(delays[i]);
    }
  }
}

async function postOnce(url, headers, body, fetchImpl) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail = json?.error?.message || json?.error || raw.slice(0, 300);
    const busy = res.status === 503 || res.status === 529 || res.status === 429;
    const msg = busy
      ? `Server ${res.status === 429 ? 'membatasi permintaan' : 'penyedia sedang penuh'} (${res.status}). Tunggu sebentar lalu klik "Jalankan lagi", atau ganti model.`
      : `Penyedia membalas ${res.status}: ${detail}`;
    throw Object.assign(new Error(msg), {
      status: res.status === 401 || res.status === 403 ? 401 : busy ? 503 : 502,
      upstream: res.status,
    });
  }
  return json;
}

export async function callProvider(
  { provider, model, system, messages, tools, maxTokens = 4096, apiKey, retryDelays },
  fetchImpl = fetch,
) {
  if (provider === 'anthropic') {
    const clean = messages.map((m) =>
      Array.isArray(m.content) ? { ...m, content: m.content.map(({ extra_content, ...b }) => b) } : m,
    );
    const body = { model, max_tokens: maxTokens, messages: clean };
    if (system) body.system = system;
    if (tools?.length) body.tools = tools;
    const json = await postJson(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body,
      fetchImpl,
      retryDelays,
    );
    return { content: json.content || [], stop_reason: json.stop_reason, usage: json.usage || null };
  }
  const base = OPENAI_COMPAT_BASE[provider];
  if (!base) throw Object.assign(new Error(`Penyedia tidak dikenal: ${provider}`), { status: 400 });
  const body = { model, messages: toOpenAIMessages(system, messages, provider) };
  if (tools?.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    }));
  }
  const json = await postJson(`${base}/chat/completions`, { authorization: `Bearer ${apiKey}` }, body, fetchImpl, retryDelays);
  return fromOpenAIResponse(json);
}

// Penyedia tiruan: skenario tetap supaya aplikasi bisa dicoba tanpa kunci API.
export function mockResponse({ messages, tools }) {
  const names = new Set((tools || []).map((t) => t.name));
  const first = messages.find((m) => m.role === 'user');
  const task = (typeof first?.content === 'string' ? first.content : textOf(first?.content || [])).trim();
  const short = task.replace(/\s+/g, ' ').slice(0, 80) || 'Proyek baru';
  const done = messages.reduce(
    (n, m) => n + (Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result').length : 0),
    0,
  );
  const use = (name, input, text) => ({
    content: [
      ...(text ? [{ type: 'text', text }] : []),
      { type: 'tool_use', id: `mock_${done}_${name}`, name, input },
    ],
    stop_reason: 'tool_use',
    usage: null,
  });
  if (!names.has('write_file')) {
    return { content: [{ type: 'text', text: `(mock) Diterima: ${short}` }], stop_reason: 'end_turn', usage: null };
  }
  const esc = short.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const steps = [
    () =>
      use(
        'create_artifact',
        {
          title: 'Rencana',
          content: `# Rencana\n\nTugas: ${short}\n\n1. Buat halaman utama\n2. Periksa hasil di pratinjau\n3. Tulis ringkasan`,
        },
        'Aku susun rencana dulu.',
      ),
    () =>
      use(
        'write_file',
        {
          path: 'index.html',
          content: `<!doctype html>\n<html lang="id"><head><meta charset="utf-8"><title>${esc}</title>\n<style>body{font-family:system-ui;background:#0e1116;color:#e6e9ee;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:32rem;padding:2rem}h1{margin:0 0 .5rem}p{color:#8b95a3}</style></head>\n<body><main><h1>${esc}</h1><p>Dibuat oleh agen tiruan. Hubungkan penyedia AI sungguhan di Pengaturan untuk hasil nyata.</p></main></body></html>\n`,
        },
        'Menulis halaman utama.',
      ),
    () => use('check_preview', {}, 'Memeriksa pratinjau.'),
    () =>
      use('create_artifact', {
        title: 'Ringkasan',
        content: `# Ringkasan\n\nHalaman \`index.html\` sudah dibuat untuk: ${short}.\n\nPratinjau diperiksa tanpa galat.`,
      }),
  ];
  if (done < steps.length) return steps[done]();
  return { content: [{ type: 'text', text: 'Selesai. Cek pratinjau dan ringkasan.' }], stop_reason: 'end_turn', usage: null };
}
