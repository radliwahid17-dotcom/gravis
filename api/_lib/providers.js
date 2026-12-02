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

// Penyedia tiruan: tanpa kunci API, tapi tetap menghasilkan halaman yang layak dipamerkan.
// Jenis halaman dipilih dari kata kunci tugas; isinya dibuat dari tugas itu sendiri.
const escHtml = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function demoKind(task) {
  const t = task.toLowerCase();
  if (/kalkulator|hitung|calculator|tip\b|patungan|split/.test(t)) return 'calc';
  if (/kopi|coffee|cafe|kafe|resto|makan|menu|warung|bakery|roti/.test(t)) return 'cafe';
  if (/portofolio|portfolio|\bcv\b|resume|profil saya/.test(t)) return 'folio';
  if (/todo|to-do|tugas harian|daftar|checklist|catatan/.test(t)) return 'todo';
  return 'landing';
}

const BASE_CSS = `:root{--bg:#f6f1e9;--ink:#1d1a16;--soft:#6b6257;--card:#fffaf2;--line:#e6dccd;--acc:#c2601e}
[data-theme="dark"]{--bg:#14110e;--ink:#f1ebe2;--soft:#a89e91;--card:#1d1915;--line:#2f2922;--acc:#f0a25a}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink);line-height:1.55;transition:background .3s,color .3s}
main{max-width:58rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
header.bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:3rem}
.logo{font-weight:800;letter-spacing:-.02em}
button{font:inherit;cursor:pointer;border-radius:.7rem;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:.65rem 1.1rem;min-height:44px}
button.cta{background:var(--acc);border-color:var(--acc);color:#fff;font-weight:700}
h1{font-size:clamp(2.2rem,6vw,3.8rem);line-height:1.05;letter-spacing:-.03em;margin:0 0 1rem}
.lead{color:var(--soft);font-size:1.15rem;max-width:36rem;margin:0 0 2rem}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:1rem;margin-top:2.5rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:1rem;padding:1.25rem}
.card h3{margin:.2rem 0 .3rem}.card p{margin:0;color:var(--soft)}
.price{font-weight:800;color:var(--acc)}
footer{margin-top:4rem;color:var(--soft);font-size:.9rem}
input{font:inherit;width:100%;padding:.7rem .9rem;border-radius:.7rem;border:1px solid var(--line);background:var(--card);color:var(--ink);min-height:44px}
label{display:block;font-size:.9rem;color:var(--soft);margin:.9rem 0 .35rem}
.big{font-size:2.6rem;font-weight:800;letter-spacing:-.02em}
`;

const THEME_JS = `const store={get(k){try{return localStorage.getItem(k);}catch(e){return null;}},set(k,v){try{localStorage.setItem(k,v);}catch(e){}}};
const root=document.documentElement;
const btn=document.getElementById('theme');
const saved=store.get('tema');
if(saved)root.dataset.theme=saved;
const label=()=>btn.textContent=root.dataset.theme==='dark'?'Mode terang':'Mode gelap';
label();
btn.addEventListener('click',()=>{root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';store.set('tema',root.dataset.theme);label();});
`;

function demoProject(task) {
  const kind = demoKind(task);
  const title = escHtml(task.replace(/\s+/g, ' ').trim().replace(/^(buat|bikin|buatkan|bikinin)\s+/i, '').slice(0, 70) || 'Proyek baru');
  const cap = title.charAt(0).toUpperCase() + title.slice(1);
  const brand = { cafe: 'Kedai Senja', calc: 'Patungan', folio: '[NAMA KAMU]', todo: 'Daftarku' }[kind] || cap.split(' ').slice(0, 2).join(' ');
  const bar = `<header class="bar"><span class="logo">${brand}</span><button id="theme" type="button">Mode gelap</button></header>`;
  const foot = `<footer>Dibuat agen tiruan Gravis dari tugas: “${title}”. Hubungkan AI sungguhan di Pengaturan untuk isi yang nyata.</footer>`;
  let body = '';
  let js = THEME_JS;
  if (kind === 'cafe') {
    body = `${bar}<h1>Kopi buat sore yang pelan.</h1><p class="lead">${cap}. Diseduh pelan, disajikan hangat. Ganti teks ini dengan cerita tempatmu.</p><button class="cta" id="order">Pesan sekarang</button><p id="msg" class="lead" aria-live="polite"></p>
<section class="grid" aria-label="Menu"><article class="card"><h3>Kopi susu</h3><p>[HARGA]</p></article><article class="card"><h3>Americano</h3><p>[HARGA]</p></article><article class="card"><h3>Teh rempah</h3><p>[HARGA]</p></article><article class="card"><h3>Roti bakar</h3><p>[HARGA]</p></article></section>`;
    js += `document.getElementById('order').addEventListener('click',()=>{document.getElementById('msg').textContent='Siap! Sambungkan tombol ini ke WhatsApp atau sistem pesananmu.';});\n`;
  } else if (kind === 'calc') {
    body = `${bar}<h1>Hitung patungan, tanpa ribet.</h1><p class="lead">Isi total, tip, dan jumlah orang. Hasilnya langsung keluar.</p>
<div class="grid"><form class="card" id="f"><label for="total">Total tagihan (Rp)</label><input id="total" inputmode="numeric" value="250000"><label for="tip">Tip (%)</label><input id="tip" inputmode="numeric" value="10"><label for="org">Jumlah orang</label><input id="org" inputmode="numeric" value="4"></form>
<div class="card"><p>Per orang</p><p class="big" id="out">-</p><p id="detail"></p></div></div>`;
    js += `const $=(i)=>document.getElementById(i);const rp=(n)=>'Rp'+Math.round(n).toLocaleString('id-ID');
function hitung(){const t=+$('total').value||0,p=+$('tip').value||0,o=Math.max(1,+$('org').value||1);const all=t*(1+p/100);$('out').textContent=rp(all/o);$('detail').textContent='Total dengan tip '+rp(all);}
$('f').addEventListener('input',hitung);hitung();\n`;
  } else if (kind === 'folio') {
    body = `${bar}<h1>Halo, aku [NAMA KAMU].</h1><p class="lead">${cap}. Tulis satu kalimat tentang apa yang kamu kerjakan dan untuk siapa.</p><button class="cta" id="hire">Ajak kerja sama</button><p id="msg" class="lead" aria-live="polite"></p>
<section class="grid" aria-label="Karya"><article class="card"><h3>[Proyek 1]</h3><p>Masalah, peranmu, hasilnya.</p></article><article class="card"><h3>[Proyek 2]</h3><p>Masalah, peranmu, hasilnya.</p></article><article class="card"><h3>[Proyek 3]</h3><p>Masalah, peranmu, hasilnya.</p></article></section>`;
    js += `document.getElementById('hire').addEventListener('click',()=>{document.getElementById('msg').textContent='Ganti tombol ini dengan link email atau WhatsApp kamu.';});\n`;
  } else if (kind === 'todo') {
    body = `${bar}<h1>Satu daftar, kepala lebih ringan.</h1><p class="lead">Tulis tugas, tekan Enter, coret kalau udah beres. Tersimpan di browser ini.</p>
<form class="card" id="f"><label for="baru">Tambah tugas</label><input id="baru" placeholder="Tulis tugas lalu tekan Enter"></form><ul id="list" class="grid" style="list-style:none;padding:0"></ul>`;
    js += `const list=document.getElementById('list');let items=JSON.parse(store.get('daftar')||'[]');
function draw(){list.innerHTML='';items.forEach((t,i)=>{const li=document.createElement('li');li.className='card';const b=document.createElement('button');b.textContent='Selesai';b.onclick=()=>{items.splice(i,1);save();};li.append(t+' ',b);list.append(li);});}
function save(){store.set('daftar',JSON.stringify(items));draw();}
document.getElementById('f').addEventListener('submit',(e)=>{e.preventDefault();const v=document.getElementById('baru').value.trim();if(v){items.push(v);document.getElementById('baru').value='';save();}});draw();\n`;
  } else {
    body = `${bar}<h1>${cap}</h1><p class="lead">Halaman awal dari tugasmu. Ganti kalimat ini dengan alasan orang harus peduli.</p><button class="cta" id="go">Mulai</button><p id="msg" class="lead" aria-live="polite"></p>
<section class="grid"><article class="card"><h3>[Keunggulan 1]</h3><p>Satu kalimat yang jelas.</p></article><article class="card"><h3>[Keunggulan 2]</h3><p>Satu kalimat yang jelas.</p></article><article class="card"><h3>[Keunggulan 3]</h3><p>Satu kalimat yang jelas.</p></article></section>`;
    js += `let n=0;document.getElementById('go').addEventListener('click',()=>{n+=1;document.getElementById('msg').textContent='Tombol ini sudah diklik '+n+' kali. Arahkan ke halaman tujuanmu.';});\n`;
  }
  const dark = /gelap|dark/i.test(task) ? ' data-theme="dark"' : '';
  const html = `<!doctype html>\n<html lang="id"${dark}>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n<link rel="stylesheet" href="style.css">\n</head>\n<body>\n<main>\n${body}\n${foot}\n</main>\n<script src="script.js"></script>\n</body>\n</html>\n`;
  return { kind, html, css: BASE_CSS, js };
}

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
  const demo = demoProject(task || 'Proyek baru');
  const label = { cafe: 'halaman kafe dengan menu', calc: 'kalkulator patungan yang bisa dipakai', folio: 'halaman portofolio', todo: 'daftar tugas yang tersimpan', landing: 'halaman pembuka' }[demo.kind];
  const steps = [
    () =>
      use(
        'create_artifact',
        {
          title: 'Rencana',
          content: `# Rencana\n\nTugas: ${short}\n\nAku bikin ${label}.\n\n1. Tulis gaya dasar dan mode gelap di style.css\n2. Susun halaman di index.html\n3. Tambah interaksi di script.js\n4. Cek pratinjau sampai bersih\n5. Tulis ringkasan`,
        },
        `Oke, aku bikin ${label}. Susun rencana dulu.`,
      ),
    () => use('write_file', { path: 'style.css', content: demo.css }, 'Mulai dari gaya: warna, huruf, dan mode gelap.'),
    () => use('write_file', { path: 'index.html', content: demo.html }, 'Sekarang susun halamannya.'),
    () => use('write_file', { path: 'script.js', content: demo.js }, 'Tambah interaksi biar halamannya hidup.'),
    () => use('check_preview', {}, 'Cek pratinjau, ada galat atau nggak.'),
    () =>
      use('create_artifact', {
        title: 'Ringkasan',
        content: `# Ringkasan\n\nSudah jadi: ${label} untuk "${short}".\n\n- style.css: warna, huruf, mode terang dan gelap\n- index.html: isi halaman\n- script.js: tombol mode gelap dan interaksi\n\nYang masih perlu kamu isi: teks dalam tanda [KURUNG SIKU].\n\nIni hasil agen tiruan. Sambungkan AI sungguhan di Pengaturan untuk isi yang benar-benar sesuai tugas.`,
      }),
  ];
  if (done < steps.length) return steps[done]();
  return { content: [{ type: 'text', text: 'Kelar! Cek pratinjaunya, terus isi teks yang masih di [KURUNG SIKU].' }], stop_reason: 'end_turn', usage: null };
}
