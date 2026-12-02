import { timingSafeEqual } from 'node:crypto';

export function passcodeRequired(env = process.env) {
  return Boolean(env.APP_PASSCODE);
}

export function checkPasscode(req, env = process.env) {
  if (!env.APP_PASSCODE) return { ok: true };
  const got = Buffer.from(String(req.headers['x-passcode'] || ''));
  const want = Buffer.from(env.APP_PASSCODE);
  if (got.length === want.length && timingSafeEqual(got, want)) return { ok: true };
  return { ok: false, error: 'Passcode salah atau belum diisi' };
}

// Kunci milik server hanya boleh dipakai bila ada passcode (atau dibuka eksplisit untuk lokal).
export function serverKeysAllowed(env = process.env) {
  return passcodeRequired(env) || env.ALLOW_OPEN_SERVER_KEYS === '1';
}
