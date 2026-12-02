import { checkPasscode, serverKeysAllowed } from './_lib/auth.js';
import { PROVIDERS, callProvider, mockResponse, resolveKey } from './_lib/providers.js';

const MAX_MESSAGES = 400;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Gunakan POST' });
  const { provider = 'mock', model, system, messages, tools, max_tokens } = req.body || {};
  if (!PROVIDERS.includes(provider)) return res.status(400).json({ error: 'Penyedia tidak dikenal' });
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) {
    return res.status(400).json({ error: 'messages harus berupa array 1-400 item' });
  }

  // Mode tiruan tidak memanggil penyedia AI dan tidak memakai kunci, jadi tidak perlu passcode.
  if (provider === 'mock') {
    // Jeda kecil supaya demo terasa seperti agen sungguhan yang sedang bekerja.
    const delay = Number(process.env.MOCK_DELAY ?? 650);
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    return res.status(200).json(mockResponse({ messages, tools }));
  }

  const auth = checkPasscode(req);
  if (!auth.ok) return res.status(401).json({ error: auth.error, code: 'passcode' });

  if (!model) return res.status(400).json({ error: 'Isi nama model di Pengaturan' });
  const apiKey = resolveKey(provider, req.headers['x-user-api-key'], process.env, serverKeysAllowed());
  if (!apiKey) {
    return res.status(400).json({ error: `Belum ada kunci API untuk ${provider}. Isi di Pengaturan atau set di server.` });
  }
  try {
    const out = await callProvider({ provider, model, system, messages, tools, maxTokens: max_tokens || 4096, apiKey });
    return res.status(200).json(out);
  } catch (e) {
    return res.status(e.status || 502).json({ error: e.message });
  }
}
