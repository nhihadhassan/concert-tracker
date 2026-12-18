begin;

create table if not exists public.encore_media (
    id uuid primary key default gen_random_uuid(),
    library_id uuid not null references public.libraries(id),
    owner_id uuid not null references public.app_members(user_id),
    concert_id uuid references public.concerts(id),
    kind text not null check (kind in ('recap_photo', 'seat_view', 'clip')),
    audience text not null check (audience in ('private', 'friends')),
    caption text not null default '' check (length(caption) <= 500),
    storage_key text not null unique,
    mime_type text not null,
    size_bytes bigint not null check (size_bytes > 0),
    consented_at timestamptz not null,
    consent_scope text not null check (consent_scope in (
        'photo_share', 'seat_photo_submission', 'recording_and_household_share'
    )),
    venue text,
    section text,
    seat_row text,
    configuration text,
    obstruction text,
    status text not null default 'available'
        check (status in ('pending_review', 'available', 'rejected', 'deleted')),
    created_at timestamptz not null default now(),
    deleted_at timestamptz,
    check (kind <> 'seat_view' or (
        audience = 'private' and venue is not null and section is not null
        and configuration is not null
    )),
    check (kind <> 'clip' or audience = 'private')
);

create index if not exists encore_media_library_created_idx
    on public.encore_media(library_id, created_at desc) where deleted_at is null;
create index if not exists encore_media_owner_concert_idx
    on public.encore_media(owner_id, concert_id, kind) where deleted_at is null;

create table if not exists public.encore_media_reports (
    reporter_id uuid not null references public.app_members(user_id),
    media_id uuid not null references public.encore_media(id),
    reason text not null check (length(trim(reason)) between 1 and 500),
    created_at timestamptz not null default now(),
    primary key (reporter_id, media_id)
);

revoke all on public.encore_media, public.encore_media_reports from public;

commit;
