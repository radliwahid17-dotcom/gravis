import { passcodeRequired, serverKeysAllowed } from './_lib/auth.js';
import { serverProviders } from './_lib/providers.js';

export default function handler(req, res) {
  const syncReady = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY && passcodeRequired());
  res.status(200).json({
    passcodeRequired: passcodeRequired(),
    serverProviders: serverKeysAllowed() ? serverProviders() : [],
    sync: syncReady,
  });
}
