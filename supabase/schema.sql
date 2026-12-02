-- Jalankan di Supabase > SQL Editor.
create table if not exists public.projects (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Akses hanya lewat service key dari fungsi server (api/sync.js).
-- RLS aktif tanpa policy berarti kunci anon tidak bisa membaca atau menulis.
alter table public.projects enable row level security;
