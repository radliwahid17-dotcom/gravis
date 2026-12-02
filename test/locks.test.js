import test from 'node:test';
import assert from 'node:assert/strict';
import { acquire, tryAcquire, release, releaseAll, heldBy, ownerOf, forget, onChange, snapshot } from '../public/js/locks.js';

test.afterEach(() => {
  for (const p of Object.keys(snapshot())) forget(p);
  onChange(() => {});
});

test('pemegang pertama menang, pemiliknya sendiri boleh lagi', () => {
  assert.equal(tryAcquire('a.html', 'ag1'), true);
  assert.equal(tryAcquire('a.html', 'ag1'), true);
  assert.equal(tryAcquire('a.html', 'ag2'), false);
  assert.equal(ownerOf('a.html'), 'ag1');
  assert.deepEqual(heldBy('ag1'), ['a.html']);
});

test('agen kedua lanjut begitu file dilepas', async () => {
  tryAcquire('a.html', 'ag1');
  const waiting = acquire('a.html', 'ag2', { timeout: 2000 });
  release('a.html', 'ag1');
  assert.equal(await waiting, true);
  assert.equal(ownerOf('a.html'), 'ag2');
});

test('menunggu menyerah saat waktu habis dan file tetap milik pemegangnya', async () => {
  tryAcquire('a.html', 'ag1');
  assert.equal(await acquire('a.html', 'ag2', { timeout: 20 }), false);
  assert.equal(ownerOf('a.html'), 'ag1');
});

test('agen yang dihentikan berhenti menunggu', async () => {
  tryAcquire('a.html', 'ag1');
  const ctrl = new AbortController();
  const waiting = acquire('a.html', 'ag2', { timeout: 5000, signal: ctrl.signal });
  ctrl.abort();
  assert.equal(await waiting, false);
});

test('hanya satu penunggu yang dapat giliran', async () => {
  tryAcquire('a.html', 'ag1');
  const w2 = acquire('a.html', 'ag2', { timeout: 1000 });
  const w3 = acquire('a.html', 'ag3', { timeout: 60 });
  release('a.html', 'ag1');
  assert.deepEqual(await Promise.all([w2, w3]), [true, false]);
  assert.equal(ownerOf('a.html'), 'ag2');
});

test('release oleh bukan pemilik diabaikan, releaseAll melepas semua', () => {
  tryAcquire('a.html', 'ag1');
  tryAcquire('b.css', 'ag1');
  assert.equal(release('a.html', 'ag2'), false);
  assert.equal(ownerOf('a.html'), 'ag1');
  assert.deepEqual(releaseAll('ag1').sort(), ['a.html', 'b.css']);
  assert.deepEqual(snapshot(), {});
});

test('perubahan kepemilikan dilaporkan ke UI', () => {
  const seen = [];
  onChange((s) => seen.push(s));
  tryAcquire('a.html', 'ag1');
  release('a.html', 'ag1');
  assert.deepEqual(seen, [{ 'a.html': 'ag1' }, {}]);
});

test('zip: CRC32 dan struktur arsip benar', async () => {
  const { crc32, makeZip } = await import('../public/js/zip.js');
  assert.equal(crc32(new TextEncoder().encode('hello')), 0x3610a686);
  const z = makeZip({ 'a.txt': 'halo', 'css/b.css': 'x{}' }, new Date(2026, 0, 1));
  const v = new DataView(z.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(v.getUint16(z.length - 22 + 10, true), 2);
});
