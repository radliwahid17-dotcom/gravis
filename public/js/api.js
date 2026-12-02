import { state } from './state.js';

function headers() {
  const s = state.settings;
  const h = { 'content-type': 'application/json' };
  if (s.passcode) h['x-passcode'] = s.passcode;
  if (s.apiKey) h['x-user-api-key'] = s.apiKey;
  return h;
}

async function parse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* kosong */
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Server membalas ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function chat(body, signal) {
  const s = state.settings;
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ provider: s.provider, model: s.model, ...body }),
    signal,
  });
  return parse(res);
}

export async function getConfig() {
  try {
    return await parse(await fetch('/api/config'));
  } catch {
    return { passcodeRequired: false, serverProviders: [], sync: false };
  }
}

export async function pushProject(data) {
  const res = await fetch('/api/sync', {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify({ id: state.settings.projectId, data }),
  });
  return parse(res);
}

export async function pullProject() {
  const res = await fetch(`/api/sync?id=${encodeURIComponent(state.settings.projectId)}`, { headers: headers() });
  return parse(res);
}
