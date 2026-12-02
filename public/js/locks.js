// Kepemilikan file antar-agen. Satu agen memegang file sejak ia mengubahnya
// sampai ia berhenti, supaya agen lain tidak menimpa pekerjaan yang belum selesai.
const owners = new Map(); // path -> agentId
const waiters = new Map(); // path -> Set<fn>
let notify = () => {};

export function onChange(fn) {
  notify = fn;
}

export const snapshot = () => Object.fromEntries(owners);
export const ownerOf = (path) => owners.get(path) || null;
export const heldBy = (agentId) => [...owners.entries()].filter(([, id]) => id === agentId).map(([p]) => p);

function wake(path) {
  for (const fn of [...(waiters.get(path) || [])]) fn();
}

export function tryAcquire(path, agentId) {
  const cur = owners.get(path);
  if (cur === agentId) return true;
  if (cur) return false;
  owners.set(path, agentId);
  notify(snapshot());
  return true;
}

// Menunggu file bebas. Mengembalikan false bila waktu habis atau agen dihentikan.
export function acquire(path, agentId, { timeout = 30000, signal } = {}) {
  if (tryAcquire(path, agentId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      waiters.get(path)?.delete(onRelease);
      signal?.removeEventListener('abort', onAbort);
      resolve(v);
    };
    const onRelease = () => {
      if (tryAcquire(path, agentId)) finish(true);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), timeout);
    const set = waiters.get(path) || new Set();
    set.add(onRelease);
    waiters.set(path, set);
    signal?.addEventListener('abort', onAbort);
  });
}

export function release(path, agentId) {
  if (owners.get(path) !== agentId) return false;
  owners.delete(path);
  notify(snapshot());
  wake(path);
  return true;
}

export function releaseAll(agentId) {
  const mine = heldBy(agentId);
  if (!mine.length) return [];
  for (const p of mine) owners.delete(p);
  notify(snapshot());
  for (const p of mine) wake(p);
  return mine;
}

// Dipakai saat file dihapus atau proyek di-reset.
export function forget(path) {
  if (!owners.delete(path)) return;
  notify(snapshot());
  wake(path);
}
