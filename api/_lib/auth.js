import { timingSafeEqual } from 'node:crypto';

export function passcodeRequired(env = process.env) {
  return Boolean(env.APP_PASSCODE);
}

export function checkPasscode(req, env = process.env) {
  if (!env.APP_PASSCODE) return { ok: true };
  const got = Buffer.from(String(req.headers['x-passcode'] || ''));
  const want = Buffer.from(env.APP_PASSCODE);
  if (got.length === want.length && timingSafeEqual(got, want)) return { ok: true };
  return {
    ok: false,
    error: req.headers['x-passcode']
      ? 'Passcode salah. Samakan dengan APP_PASSCODE di Vercel, lalu isi di Pengaturan.'
      : 'Server Gravis dikunci passcode. Isi Passcode server di Pengaturan (sama dengan APP_PASSCODE di Vercel).',
  };
}

// Kunci milik server hanya boleh dipakai bila ada passcode (atau dibuka eksplisit untuk lokal).
export function serverKeysAllowed(env = process.env) {
  return passcodeRequired(env) || env.ALLOW_OPEN_SERVER_KEYS === '1';
}
