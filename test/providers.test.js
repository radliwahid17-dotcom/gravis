import test from 'node:test';
import assert from 'node:assert/strict';
import { toOpenAIMessages, fromOpenAIResponse, mockResponse, callProvider, resolveKey } from '../api/_lib/providers.js';
import { buildPreviewHtml } from '../public/js/preview.js';
import { md } from '../public/js/md.js';

const tools = [{ name: 'write_file', input_schema: { type: 'object', properties: {} } }];

test('toOpenAIMessages menerjemahkan tool_use dan tool_result', () => {
  const out = toOpenAIMessages('sys', [
    { role: 'user', content: 'halo' },
    { role: 'assistant', content: [{ type: 'text', text: 'oke' }, { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'isi' }] },
  ]);
  assert.equal(out[0].role, 'system');
  assert.equal(out[2].tool_calls[0].function.arguments, '{"path":"a"}');
  assert.deepEqual(out[3], { role: 'tool', tool_call_id: 't1', content: 'isi' });
});

test('fromOpenAIResponse membaca tool_calls dan argumen rusak', () => {
  const r = fromOpenAIResponse({
    choices: [{ finish_reason: 'tool_calls', message: { content: 'hi', tool_calls: [{ id: 'x', function: { name: 'f', arguments: '{bukan json' } }] } }],
  });
  assert.equal(r.stop_reason, 'tool_use');
  assert.deepEqual(r.content[1].input, {});
});

test('mock menjalankan skenario lalu selesai', () => {
  const messages = [{ role: 'user', content: 'buat halaman <b>' }];
  const seen = [];
  for (let i = 0; i < 10; i += 1) {
    const r = mockResponse({ messages, tools: [...tools, { name: 'check_preview' }, { name: 'create_artifact' }] });
    const use = r.content.find((b) => b.type === 'tool_use');
    if (!use) break;
    seen.push(use.name);
    messages.push({ role: 'assistant', content: r.content });
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'ok' }] });
  }
  assert.deepEqual(seen, ['create_artifact', 'write_file', 'write_file', 'write_file', 'check_preview', 'create_artifact']);
});

test('mock memilih jenis halaman dari tugas', () => {
  const html = (task) => {
    const messages = [{ role: 'user', content: task }];
    for (let i = 0; i < 3; i += 1) {
      const r = mockResponse({ messages, tools });
      const use = r.content.find((b) => b.type === 'tool_use');
      if (use.name === 'write_file' && use.input.path === 'index.html') return use.input.content;
      messages.push({ role: 'assistant', content: r.content });
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'ok' }] });
    }
    return '';
  };
  assert.match(html('Buat kalkulator tip'), /id="total"/);
  assert.match(html('Landing page kopi'), /aria-label="Menu"/);
  assert.match(html('Landing page kopi dengan mode gelap'), /data-theme="dark"/);
});

test('mock meng-escape tugas di HTML yang ditulis', () => {
  const messages = [
    { role: 'user', content: '<script>x</script>' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'create_artifact', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'b', name: 'write_file', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }] },
  ];
  const r = mockResponse({ messages, tools });
  const use = r.content.find((b) => b.type === 'tool_use');
  assert.equal(use.name, 'write_file');
  assert.equal(use.input.path, 'index.html');
  assert.ok(!use.input.content.includes('<script>x'));
  assert.ok(use.input.content.includes('&lt;script&gt;'));
});

test('callProvider anthropic memakai header dan format yang benar', async () => {
  let seen;
  const fake = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }), { status: 200 });
  };
  const r = await callProvider({ provider: 'anthropic', model: 'm', system: 's', messages: [{ role: 'user', content: 'a' }], tools, apiKey: 'K' }, fake);
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers['x-api-key'], 'K');
  assert.equal(JSON.parse(seen.init.body).system, 's');
  assert.equal(r.content[0].text, 'ok');
});

test('callProvider gemini memakai endpoint kompatibel OpenAI', async () => {
  let seen;
  const fake = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'hai' } }] }), { status: 200 });
  };
  const r = await callProvider({ provider: 'gemini', model: 'm', messages: [{ role: 'user', content: 'a' }], apiKey: 'K' }, fake);
  assert.match(seen.url, /generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);
  assert.equal(seen.init.headers.authorization, 'Bearer K');
  assert.equal(r.content[0].text, 'hai');
});

test('callProvider memetakan 401 dan menolak penyedia asing', async () => {
  const fake = async () => new Response(JSON.stringify({ error: { message: 'kunci salah' } }), { status: 401 });
  await assert.rejects(callProvider({ provider: 'openai', model: 'm', messages: [], apiKey: 'K' }, fake), (e) => e.status === 401 && /kunci salah/.test(e.message));
  await assert.rejects(callProvider({ provider: 'evil', model: 'm', messages: [], apiKey: 'K' }, fake), (e) => e.status === 400);
});

test('resolveKey tidak memakai kunci server kecuali diizinkan', () => {
  const env = { ANTHROPIC_API_KEY: 'srv' };
  assert.equal(resolveKey('anthropic', '', env, false), '');
  assert.equal(resolveKey('anthropic', '', env, true), 'srv');
  assert.equal(resolveKey('anthropic', 'user', env, false), 'user');
});

test('buildPreviewHtml menyisipkan css dan js lokal, tidak menyentuh CDN', () => {
  const files = {
    'index.html': '<html><head><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="https://x.test/a.css"></head><body><script src="./s.js"></script><script src="https://cdn.test/l.js"></script></body></html>',
    'style.css': 'b{color:red}',
    's.js': 'var a="</script>";',
  };
  const html = buildPreviewHtml(files, { bridge: 'window.__b=1' });
  assert.match(html, /<style data-src="style\.css">b\{color:red\}<\/style>/);
  assert.match(html, /<script data-src="s\.js">var a="<\\\/script>";<\/script>/);
  assert.match(html, /href="https:\/\/x\.test\/a\.css"/);
  assert.match(html, /src="https:\/\/cdn\.test\/l\.js"/);
  assert.ok(html.indexOf('window.__b=1') < html.indexOf('data-src="s.js"'));
});

test('md meng-escape HTML dan merender daftar', () => {
  const out = md('# Judul\n- a <b>\n- b\n\n```\n<x>\n```');
  assert.match(out, /<h2>Judul<\/h2>/);
  assert.match(out, /<li>a &lt;b&gt;<\/li>/);
  assert.match(out, /<pre><code>&lt;x&gt;<\/code><\/pre>/);
});

test('callProvider mencoba ulang saat 503 lalu berhasil', async () => {
  let calls = 0;
  const fake = async () => {
    calls += 1;
    if (calls < 3) return new Response(JSON.stringify({ error: { message: 'penuh' } }), { status: 503 });
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }), { status: 200 });
  };
  const r = await callProvider({ provider: 'gemini', model: 'm', messages: [{ role: 'user', content: 'a' }], apiKey: 'K', retryDelays: [1, 1, 1] }, fake);
  assert.equal(calls, 3);
  assert.equal(r.content[0].text, 'ok');
});

test('callProvider menyerah setelah 503 berulang dengan pesan jelas, dan tidak mengulang 400', async () => {
  let calls = 0;
  const busy = async () => { calls += 1; return new Response('{}', { status: 503 }); };
  await assert.rejects(callProvider({ provider: 'gemini', model: 'm', messages: [], apiKey: 'K', retryDelays: [1, 1] }, busy), (e) => e.status === 503 && /penuh/.test(e.message));
  assert.equal(calls, 3);
  calls = 0;
  const bad = async () => { calls += 1; return new Response('{}', { status: 400 }); };
  await assert.rejects(callProvider({ provider: 'gemini', model: 'm', messages: [], apiKey: 'K', retryDelays: [1, 1] }, bad));
  assert.equal(calls, 1);
});

test('thought_signature Gemini disimpan dan dikirim balik', () => {
  const r = fromOpenAIResponse({
    choices: [{ message: { tool_calls: [{ id: 'c1', function: { name: 'list_files', arguments: '{}' }, extra_content: { google: { thought_signature: 'SIG' } } }] } }],
  });
  assert.equal(r.content[0].extra_content.google.thought_signature, 'SIG');
  const out = toOpenAIMessages('', [{ role: 'user', content: 'x' }, { role: 'assistant', content: r.content }], 'gemini');
  assert.equal(out[1].tool_calls[0].extra_content.google.thought_signature, 'SIG');
});

test('riwayat Gemini tanpa tanda tangan diberi pengganti, penyedia lain tidak', () => {
  const msgs = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'f', input: {} }, { type: 'tool_use', id: 'b', name: 'g', input: {} }] }];
  const g = toOpenAIMessages('', msgs, 'gemini')[0].tool_calls;
  assert.equal(g[0].extra_content.google.thought_signature, 'skip_thought_signature_validator');
  assert.equal(g[1].extra_content, undefined);
  assert.equal(toOpenAIMessages('', msgs, 'openai')[0].tool_calls[0].extra_content, undefined);
});

test('anthropic tidak menerima field extra_content', async () => {
  let sent;
  const fake = async (url, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ content: [], stop_reason: 'end_turn' })); };
  await callProvider({ provider: 'anthropic', model: 'm', apiKey: 'K', messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'f', input: {}, extra_content: { x: 1 } }] }] }, fake);
  assert.equal(sent.messages[0].content[0].extra_content, undefined);
});

test('skrip demo tiruan tidak memakai localStorage tanpa pengaman', () => {
  for (const task of ['kalkulator tip', 'kopi', 'portofolio', 'todo list', 'apa saja']) {
    const messages = [{ role: 'user', content: task }];
    let js = '';
    for (let i = 0; i < 5 && !js; i += 1) {
      const r = mockResponse({ messages, tools });
      const use = r.content.find((b) => b.type === 'tool_use');
      if (use.input.path === 'script.js') js = use.input.content;
      messages.push({ role: 'assistant', content: r.content });
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'ok' }] });
    }
    assert.ok(js, task);
    assert.equal(js.match(/localStorage/g).length, 2, task);
    assert.doesNotThrow(() => new Function(js), task);
  }
});
