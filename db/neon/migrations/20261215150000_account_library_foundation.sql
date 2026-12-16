begin;

-- Keep access metadata separate from existing journal rows. Updates to the
-- journal rows advance their versions and change their audit history.
create table if not exists public.libraries (
    id uuid primary key,
    name text not null check (length(trim(name)) between 1 and 100)
);

create table if not exists public.library_memberships (
    library_id uuid not null references public.libraries(id),
    member_id uuid not null references public.app_members(user_id),
    role text not null check (role in ('owner', 'editor')),
    primary key (library_id, member_id)
);
create index if not exists library_memberships_member_idx
    on public.library_memberships(member_id, library_id);

create table if not exists public.auth_identities (
    issuer text not null check (length(trim(issuer)) > 0),
    subject text not null check (length(trim(subject)) > 0),
    member_id uuid not null references public.app_members(user_id),
    primary key (issuer, subject),
    unique (issuer, member_id)
);

create table if not exists public.library_concerts (
    concert_id uuid primary key references public.concerts(id),
    library_id uuid not null references public.libraries(id)
);
create index if not exists library_concerts_library_idx
    on public.library_concerts(library_id, concert_id);

create table if not exists public.library_albums (
    library_id uuid not null references public.libraries(id),
    album_id uuid not null references public.albums(id),
    primary key (library_id, album_id)
);

-- Catalog metadata can belong to several shelves. Reviews have their own
-- library association so shelf membership alone does not expose a review.
create unique index if not exists album_reviews_id_album_idx
    on public.album_reviews(id, album_id);
create table if not exists public.library_album_reviews (
    album_review_id uuid primary key,
    library_id uuid not null,
    album_id uuid not null,
    foreign key (album_review_id, album_id) references public.album_reviews(id, album_id),
    foreign key (library_id, album_id) references public.library_albums(library_id, album_id)
);
create index if not exists library_album_reviews_shelf_idx
    on public.library_album_reviews(library_id, album_id);

revoke all on public.libraries, public.library_memberships, public.auth_identities,
    public.library_concerts, public.library_albums, public.library_album_reviews from public;

commit;
