begin;

create table if not exists public.social_profiles (
    member_id uuid primary key references public.app_members(user_id),
    handle text not null unique check (handle ~ '^[a-z0-9_]{3,24}$')
);

create table if not exists public.friendships (
    first_member uuid not null references public.social_profiles(member_id),
    second_member uuid not null references public.social_profiles(member_id),
    requester uuid not null references public.social_profiles(member_id),
    accepted_at timestamptz,
    primary key (first_member, second_member),
    check (first_member < second_member),
    check (requester in (first_member, second_member))
);
create index if not exists friendships_second_idx on public.friendships(second_member, first_member);

create table if not exists public.friend_controls (
    member_id uuid not null references public.social_profiles(member_id),
    other_member uuid not null references public.social_profiles(member_id),
    blocked boolean not null default false,
    muted boolean not null default false,
    primary key (member_id, other_member),
    check (member_id <> other_member)
);

create table if not exists public.social_events (
    id uuid primary key default gen_random_uuid(),
    artist text not null,
    venue text not null,
    local_date date not null,
    venue_zone text not null
);
create table if not exists public.social_event_concerts (
    concert_id uuid primary key references public.concerts(id),
    event_id uuid not null references public.social_events(id)
);
create index if not exists social_event_concerts_event_idx
    on public.social_event_concerts(event_id, concert_id);

create table if not exists public.friend_posts (
    id uuid primary key default gen_random_uuid(),
    author_id uuid not null references public.social_profiles(member_id),
    concert_id uuid not null references public.concerts(id),
    event_id uuid not null references public.social_events(id),
    kind text not null check (kind in ('going', 'review')),
    score numeric(5,2) check (score between 0 and 10),
    review_text text check (length(review_text) <= 1000),
    review_id uuid references public.concert_reviews(id),
    published_at timestamptz not null default now(),
    withdrawn_at timestamptz,
    unique (author_id, concert_id, kind),
    check (
        (kind = 'going' and score is null and review_text is null and review_id is null)
        or (kind = 'review' and (score is not null or length(trim(coalesce(review_text, ''))) > 0))
    )
);
create index if not exists friend_posts_visible_idx on public.friend_posts(author_id, published_at desc)
    where withdrawn_at is null;
create index if not exists friend_posts_event_idx on public.friend_posts(event_id)
    where withdrawn_at is null;

create table if not exists public.friend_reports (
    reporter_id uuid not null references public.social_profiles(member_id),
    post_id uuid not null references public.friend_posts(id),
    reason text not null check (length(trim(reason)) between 1 and 500),
    created_at timestamptz not null default now(),
    primary key (reporter_id, post_id)
);

revoke all on public.social_profiles, public.friendships, public.friend_controls,
    public.social_events, public.social_event_concerts, public.friend_posts,
    public.friend_reports from public;

commit;
