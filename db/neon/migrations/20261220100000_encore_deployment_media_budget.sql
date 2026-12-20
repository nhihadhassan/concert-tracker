begin;

create table if not exists public.encore_media_transfer_request_limits (
    operation text primary key check (operation in ('upload', 'download')),
    window_start timestamptz not null,
    requests integer not null check (requests > 0)
);

create index if not exists encore_media_download_usage_day_idx
    on public.encore_media_download_usage (usage_day);

revoke all on public.encore_media_transfer_request_limits from public;

commit;
