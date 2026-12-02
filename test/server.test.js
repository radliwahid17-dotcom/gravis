import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

process.env.MOCK_DELAY = '0';

let server;
let base;

test.before(async () => {
  delete process.env.APP_PASSCODE;
  delete process.env.SUPABASE_URL;
  server = createApp();
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('menyajikan halaman utama dan menolak path traversal', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Gravis/);
  const bad = await fetch(`${base}/..%2fserver.js`);
  assert.ok([403, 404].includes(bad.status));
});

test('/api/chat mock menjawab tanpa kunci', async () => {
  const r = await post('/api/chat', { provider: 'mock', messages: [{ role: 'user', content: 'tes' }], tools: [{ name: 'write_file' }] });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).stop_reason, 'tool_use');
});

test('/api/chat menolak penyedia nyata tanpa kunci dan GET', async () => {
  process.env.ANTHROPIC_API_KEY = 'rahasia-server';
  const r = await post('/api/chat', { provider: 'anthropic', model: 'm', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /kunci API/);
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal((await fetch(`${base}/api/chat`)).status, 405);
});

test('passcode wajib bila APP_PASSCODE di-set, kecuali mode tiruan', async () => {
  process.env.APP_PASSCODE = 'abc123';
  const body = { provider: 'anthropic', model: 'm', messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await post('/api/chat', body)).status, 401);
  assert.equal((await post('/api/chat', body, { 'x-passcode': 'salah!' })).status, 401);
  assert.equal((await post('/api/chat', body, { 'x-passcode': 'abc123' })).status, 400);
  const mock = { provider: 'mock', messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await post('/api/chat', mock)).status, 200);
  delete process.env.APP_PASSCODE;
});

test('/api/sync nonaktif tanpa konfigurasi lengkap', async () => {
  assert.equal((await fetch(`${base}/api/sync?id=a`)).status, 501);
});

test('/api/config tidak membocorkan nilai kunci', async () => {
  process.env.APP_PASSCODE = 'p';
  process.env.OPENAI_API_KEY = 'sk-rahasia';
  const text = await (await fetch(`${base}/api/config`)).text();
  assert.ok(!text.includes('sk-rahasia'));
  assert.deepEqual(JSON.parse(text).serverProviders, ['openai']);
  delete process.env.APP_PASSCODE;
  delete process.env.OPENAI_API_KEY;
});
