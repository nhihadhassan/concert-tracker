begin;

create table if not exists public.encore_release_catalog (
    provider text primary key,
    releases jsonb not null default '[]',
    checked_at timestamptz,
    next_attempt_at timestamptz not null default '-infinity',
    refresh_id uuid
);

revoke all on public.encore_release_catalog from public;

commit;
