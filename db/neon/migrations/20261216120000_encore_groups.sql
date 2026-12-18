begin;

create table if not exists public.encore_rooms (
    id uuid primary key default gen_random_uuid(),
    kind text not null check (kind in ('concert', 'album')),
    host_id uuid not null references public.social_profiles(member_id),
    concert_id uuid references public.concerts(id),
    album_id uuid references public.albums(id),
    title text not null check (length(trim(title)) between 1 and 120),
    artist text not null,
    subject text not null,
    venue text,
    local_date date,
    venue_zone text,
    created_at timestamptz not null default now(),
    closed_at timestamptz,
    check ((kind = 'concert' and concert_id is not null and album_id is null)
        or (kind = 'album' and album_id is not null and concert_id is null))
);
create index if not exists encore_rooms_host_idx on public.encore_rooms(host_id, created_at desc);

create table if not exists public.encore_room_members (
    room_id uuid not null references public.encore_rooms(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    joined_at timestamptz not null default now(),
    left_at timestamptz,
    removed_at timestamptz,
    muted boolean not null default false,
    rsvp text check (rsvp in ('interested', 'going', 'pass')),
    primary key (room_id, member_id)
);
create index if not exists encore_room_members_member_idx
    on public.encore_room_members(member_id, room_id) where left_at is null and removed_at is null;

create table if not exists public.encore_room_details (
    room_id uuid primary key references public.encore_rooms(id) on delete cascade,
    meetup_note text check (length(meetup_note) <= 1000),
    listening_links jsonb not null default '[]'::jsonb
        check (jsonb_typeof(listening_links) = 'array' and jsonb_array_length(listening_links) <= 5),
    listening_start timestamptz,
    listening_timezone text check (listening_timezone is null or length(trim(listening_timezone)) between 1 and 80),
    updated_at timestamptz not null default now()
);
alter table public.encore_room_details add column if not exists listening_start timestamptz;
alter table public.encore_room_details add column if not exists listening_timezone text;
create table if not exists public.encore_room_polls (
    room_id uuid primary key references public.encore_rooms(id) on delete cascade,
    question text not null check (length(trim(question)) between 1 and 200),
    options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 8),
    updated_by uuid not null references public.social_profiles(member_id),
    updated_at timestamptz not null default now()
);
create table if not exists public.encore_room_votes (
    room_id uuid not null references public.encore_rooms(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    option_index smallint not null check (option_index between 0 and 7),
    updated_at timestamptz not null default now(),
    primary key (room_id, member_id)
);
create table if not exists public.encore_room_ballots (
    room_id uuid not null references public.encore_rooms(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    track_id uuid not null references public.album_tracks(id),
    rank smallint check (rank between 1 and 100),
    created_at timestamptz not null default now(),
    primary key (room_id, member_id, track_id)
);
create table if not exists public.encore_room_reveals (
    room_id uuid primary key references public.encore_rooms(id) on delete cascade,
    revealed_by uuid not null references public.social_profiles(member_id),
    revealed_at timestamptz not null default now()
);
create table if not exists public.encore_room_messages (
    id uuid primary key default gen_random_uuid(),
    room_id uuid not null references public.encore_rooms(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    body text not null check (length(trim(body)) between 1 and 2000),
    link_kind text check (link_kind in ('concert', 'album')),
    link_id uuid,
    created_at timestamptz not null default now()
);
create table if not exists public.encore_room_message_reports (
    reporter_id uuid not null references public.social_profiles(member_id),
    message_id uuid not null references public.encore_room_messages(id) on delete cascade,
    reason text not null check (length(trim(reason)) between 1 and 500),
    created_at timestamptz not null default now(),
    primary key (reporter_id, message_id)
);
create table if not exists public.encore_room_album_scores (
    room_id uuid not null references public.encore_rooms(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    score numeric(4,2) not null check (score between 0 and 10),
    submitted_at timestamptz not null default now(),
    primary key (room_id, member_id)
);

create table if not exists public.encore_chats (
    id uuid primary key default gen_random_uuid(),
    kind text not null check (kind in ('direct', 'group')),
    name text check (name is null or length(trim(name)) between 1 and 100),
    creator_id uuid not null references public.social_profiles(member_id),
    direct_key text unique,
    created_at timestamptz not null default now(),
    check ((kind = 'direct' and direct_key is not null and name is null)
        or (kind = 'group' and direct_key is null and name is not null))
);
create table if not exists public.encore_chat_members (
    chat_id uuid not null references public.encore_chats(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    joined_at timestamptz not null default now(),
    left_at timestamptz,
    removed_at timestamptz,
    muted boolean not null default false,
    primary key (chat_id, member_id)
);
create table if not exists public.encore_chat_messages (
    id uuid primary key default gen_random_uuid(),
    chat_id uuid not null references public.encore_chats(id) on delete cascade,
    member_id uuid not null references public.social_profiles(member_id),
    body text not null check (length(trim(body)) between 1 and 2000),
    link_kind text check (link_kind in ('concert', 'album')),
    link_id uuid,
    created_at timestamptz not null default now()
);
create index if not exists encore_chat_messages_order_idx
    on public.encore_chat_messages(chat_id, created_at, id);
create table if not exists public.encore_chat_message_reports (
    reporter_id uuid not null references public.social_profiles(member_id),
    message_id uuid not null references public.encore_chat_messages(id) on delete cascade,
    reason text not null check (length(trim(reason)) between 1 and 500),
    created_at timestamptz not null default now(),
    primary key (reporter_id, message_id)
);
create index if not exists encore_room_messages_order_idx
    on public.encore_room_messages(room_id, created_at, id);

revoke all on public.encore_rooms, public.encore_room_members, public.encore_room_details,
    public.encore_room_polls, public.encore_room_votes, public.encore_room_ballots,
    public.encore_room_reveals, public.encore_room_messages from public;
revoke all on public.encore_room_message_reports, public.encore_room_album_scores,
    public.encore_chats, public.encore_chat_members, public.encore_chat_messages,
    public.encore_chat_message_reports from public;

commit;
