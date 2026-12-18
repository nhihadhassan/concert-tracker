begin;

alter table public.encore_media
    add column if not exists storage_backend text not null default 'local'
        check (storage_backend in ('local', 'r2'))
        check (storage_backend <> 'r2' or kind in ('recap_photo', 'seat_view'));

create index if not exists encore_media_concert_active_idx
    on public.encore_media(concert_id) where deleted_at is null;

create table if not exists public.encore_media_download_usage (
    member_id uuid not null references public.app_members(user_id) on delete cascade,
    concert_id uuid not null,
    usage_day date not null,
    size_bytes bigint not null check (size_bytes > 0),
    primary key (member_id, concert_id)
);

revoke all on public.encore_media_download_usage from public;

commit;
