begin;

alter table public.album_reviews drop constraint album_review_publish_content;
alter table public.album_reviews add constraint album_review_publish_content
    check (status = 'draft' or overall_score is not null
        or length(trim(coalesce(review_markdown, ''))) > 0);

alter table public.friend_posts add column audience text not null default 'friends'
    check (audience in ('friends', 'followers'));

create table public.encore_preferences (
    member_id uuid primary key references public.app_members(user_id),
    metro text,
    profile_name text check (length(profile_name) <= 60),
    radius_km integer not null default 50 check (radius_km between 5 and 100),
    favorite_artists text[] not null default '{}',
    favorite_venues text[] not null default '{}',
    favorite_genres text[] not null default '{}',
    show_profile boolean not null default false,
    onboarding_completed boolean not null default false
);

create table public.encore_follows (
    follower_id uuid not null references public.social_profiles(member_id),
    author_id uuid not null references public.social_profiles(member_id),
    primary key (follower_id, author_id),
    check (follower_id <> author_id)
);

create table public.encore_album_activity (
    id uuid primary key default gen_random_uuid(),
    author_id uuid not null references public.social_profiles(member_id),
    album_id uuid not null references public.albums(id),
    review_id uuid not null references public.album_reviews(id),
    audience text not null check (audience in ('friends', 'followers')),
    score numeric(5,2) check (score between 0 and 10),
    review_text text check (length(review_text) <= 1000),
    published_at timestamptz not null default now(),
    withdrawn_at timestamptz,
    unique (author_id, album_id),
    check (score is not null or nullif(trim(review_text), '') is not null)
);

create index encore_album_activity_visible_idx
    on public.encore_album_activity (published_at desc, id desc) where withdrawn_at is null;
create index encore_concert_activity_visible_idx
    on public.friend_posts (published_at desc, id desc) where withdrawn_at is null;

create table public.encore_album_favorites (
    member_id uuid not null references public.app_members(user_id),
    album_id uuid not null references public.albums(id),
    primary key (member_id, album_id)
);
create table public.encore_track_favorites (
    member_id uuid not null references public.app_members(user_id),
    track_id uuid not null references public.album_tracks(id),
    primary key (member_id, track_id)
);
create table public.encore_show_favorites (
    member_id uuid not null references public.app_members(user_id),
    concert_id uuid not null references public.concerts(id),
    primary key (member_id, concert_id)
);
create table public.encore_album_listens (
    member_id uuid not null references public.app_members(user_id),
    album_id uuid not null references public.albums(id),
    listened_on date not null,
    primary key (member_id, album_id, listened_on)
);
create table public.encore_release_watch (
    id uuid primary key default gen_random_uuid(),
    member_id uuid not null references public.app_members(user_id),
    artist text not null,
    title text not null,
    announced_date date not null,
    precision text not null check (precision in ('year', 'month', 'day')),
    source_url text not null,
    checked_at timestamptz not null default now(),
    unique (member_id, artist, title, source_url)
);
create table public.encore_performances (
    id uuid primary key default gen_random_uuid(),
    ticketmaster_id text not null unique
);
create table public.encore_performance_journals (
    performance_id uuid not null references public.encore_performances(id),
    library_id uuid not null references public.libraries(id),
    concert_id uuid not null references public.concerts(id),
    primary key (performance_id, library_id),
    unique (concert_id)
);

create table public.encore_discovery_preferences (
    member_id uuid not null references public.app_members(user_id),
    provider_id text not null,
    state text not null check (state in ('saved', 'hidden')),
    primary key (member_id, provider_id)
);
create table public.encore_activity_reports (
    reporter_id uuid not null references public.app_members(user_id),
    post_id uuid not null,
    reason text not null check (length(trim(reason)) between 1 and 500),
    created_at timestamptz not null default now(),
    primary key (reporter_id, post_id)
);
create table public.encore_supporter_interest (
    member_id uuid primary key references public.app_members(user_id),
    feature text not null check (feature in ('advanced_stats', 'recaps', 'media')),
    billing_period text not null check (billing_period in ('monthly', 'annual')),
    updated_at timestamptz not null default now()
);

revoke all on public.encore_preferences, public.encore_follows, public.encore_album_activity,
    public.encore_album_favorites, public.encore_track_favorites, public.encore_show_favorites,
    public.encore_album_listens, public.encore_release_watch, public.encore_discovery_preferences,
    public.encore_activity_reports, public.encore_supporter_interest,
    public.encore_performances, public.encore_performance_journals from public;

commit;
