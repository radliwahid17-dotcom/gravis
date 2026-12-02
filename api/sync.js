import { checkPasscode, passcodeRequired } from './_lib/auth.js';

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_BYTES = 3_500_000;

function supabase(path, init = {}) {
  const base = process.env.SUPABASE_URL.replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json', ...init.headers },
  });
}

export default async function handler(req, res) {
  // Sinkronisasi memakai service key, jadi wajib dilindungi passcode.
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY || !passcodeRequired()) {
    return res.status(501).json({ error: 'Sinkronisasi belum aktif: set SUPABASE_URL, SUPABASE_SERVICE_KEY, dan APP_PASSCODE' });
  }
  const auth = checkPasscode(req);
  if (!auth.ok) return res.status(401).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const id = String(req.query?.id || new URL(req.url, 'http://x').searchParams.get('id') || '');
      if (!ID_RE.test(id)) return res.status(400).json({ error: 'id tidak valid' });
      const r = await supabase(`projects?id=eq.${encodeURIComponent(id)}&select=id,data,updated_at`);
      if (!r.ok) return res.status(502).json({ error: `Supabase ${r.status}` });
      const rows = await r.json();
      if (!rows.length) return res.status(404).json({ error: 'Proyek belum ada di cloud' });
      return res.status(200).json(rows[0]);
    }
    if (req.method === 'PUT') {
      const { id, data } = req.body || {};
      if (!ID_RE.test(String(id))) return res.status(400).json({ error: 'id tidak valid' });
      if (!data || typeof data !== 'object') return res.status(400).json({ error: 'data wajib berupa objek' });
      if (JSON.stringify(data).length > MAX_BYTES) return res.status(413).json({ error: 'Proyek terlalu besar untuk disinkronkan' });
      const r = await supabase('projects?on_conflict=id', {
        method: 'POST',
        headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ id, data, updated_at: new Date().toISOString() }),
      });
      if (!r.ok) return res.status(502).json({ error: `Supabase ${r.status}` });
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'Gunakan GET atau PUT' });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
}
