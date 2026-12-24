begin;

-- Which catalog artist a typed name means. A name with no match keeps a null artist.
create table if not exists public.encore_artists (
    name_key text primary key,
    artist_id bigint,
    name text,
    refresh_after timestamptz not null
);

-- One row per album, whatever edition. Public catalog facts shared by every library.
create table if not exists public.encore_catalog_albums (
    artist_id bigint not null,
    title_key text not null,
    album_id bigint not null,
    title text not null,
    artist text not null,
    released date,
    kind text not null check (kind in ('album', 'ep', 'other')),
    artwork_url text,
    store_url text,
    songs jsonb,
    primary key (artist_id, title_key)
);
create index if not exists encore_catalog_albums_album_idx
    on public.encore_catalog_albums (album_id);

-- The album a show goes with, worked out once for everyone who was there.
create table if not exists public.encore_show_albums (
    artist_key text not null,
    show_date date not null,
    album_id bigint,
    source text check (source in ('tour', 'setlist', 'recent', 'known')),
    source_name text,
    source_url text,
    played bigint[],
    checked_at timestamptz,
    next_attempt_at timestamptz not null default '-infinity',
    refresh_id uuid,
    primary key (artist_key, show_date)
);

-- What one member said about the album for one of their shows.
create table if not exists public.encore_show_album_answers (
    member_id uuid not null references public.app_members(user_id),
    concert_id uuid not null references public.concerts(id),
    artist_key text not null,
    show_date date not null,
    album_id bigint not null,
    corrected boolean not null default false,
    answer text check (answer in ('seen', 'saved', 'known', 'dismissed')),
    updated_at timestamptz not null default now(),
    primary key (member_id, concert_id, artist_key)
);
create index if not exists encore_show_album_answers_show_idx
    on public.encore_show_album_answers (artist_key, show_date) where corrected;

-- Who a member saw at a festival. Each act then gets its own album.
create table if not exists public.encore_festival_acts (
    member_id uuid not null references public.app_members(user_id),
    concert_id uuid not null references public.concerts(id),
    acts text[] not null check (cardinality(acts) between 1 and 30),
    primary key (member_id, concert_id)
);

revoke all on public.encore_festival_acts, public.encore_artists, public.encore_catalog_albums, public.encore_show_albums,
    public.encore_show_album_answers from public;

commit;
