begin;

-- Each member's choices about suggestions. Every permission keeps the date it last changed.
-- Anything beyond suggestions for themselves is off until they turn it on.
create table if not exists public.encore_taste_settings (
    member_id uuid primary key references public.app_members(user_id),
    suggestions boolean not null default true,
    suggestions_at timestamptz,
    offers boolean not null default false,
    offers_at timestamptz,
    totals boolean not null default false,
    totals_at timestamptz,
    picked_at timestamptz,
    -- "Start over": anything noted before this no longer counts.
    reset_at timestamptz
);

-- What was suggested to a member, for how many days, and what they said.
create table if not exists public.encore_suggestions (
    member_id uuid not null references public.app_members(user_id),
    album_id bigint not null,
    artist text not null,
    title text not null,
    kind text not null,
    days_shown integer not null default 1,
    first_shown date not null default current_date,
    last_shown date not null default current_date,
    answer text check (answer in ('later', 'saved', 'known', 'dismissed')),
    answered_at timestamptz,
    primary key (member_id, album_id)
);

-- A summary of someone's own listening file, made on their device. The file is never sent.
create table if not exists public.encore_listening (
    member_id uuid primary key references public.app_members(user_id),
    artists jsonb not null check (jsonb_typeof(artists) = 'array'),
    albums jsonb not null check (jsonb_typeof(albums) = 'array'),
    first_day date,
    last_day date,
    added_at timestamptz not null default now()
);

revoke all on public.encore_taste_settings, public.encore_suggestions, public.encore_listening
    from public;

commit;
