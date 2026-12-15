create table if not exists public.encore_neon_backup (
    captured_at timestamptz primary key,
    library jsonb not null,
    checksums jsonb not null
);

alter table public.encore_neon_backup enable row level security;
revoke all on public.encore_neon_backup from public, anon, authenticated;
grant select, insert, delete on public.encore_neon_backup to service_role;
