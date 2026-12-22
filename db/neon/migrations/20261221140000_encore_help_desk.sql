begin;

create table if not exists public.encore_feedback (
    id uuid primary key default gen_random_uuid(),
    member_id uuid not null references public.app_members(user_id) on delete cascade,
    kind text not null check (kind in ('idea', 'problem', 'other')),
    message text not null check (char_length(message) between 1 and 1000),
    page text not null default '' check (char_length(page) <= 120),
    created_at timestamptz not null default now()
);

create table if not exists public.encore_help_usage (
    member_id uuid primary key references public.app_members(user_id) on delete cascade,
    day date not null,
    requests integer not null check (requests > 0)
);

revoke all on public.encore_feedback, public.encore_help_usage from public;

commit;
