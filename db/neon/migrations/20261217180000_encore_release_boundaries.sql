begin;

alter table public.encore_media add column if not exists storage_bucket text;
update public.encore_media
set storage_bucket = 'encore-photos'
where storage_backend = 'r2' and storage_bucket is null;
alter table public.encore_media drop constraint if exists encore_media_storage_bucket_check;
alter table public.encore_media add constraint encore_media_storage_bucket_check check (
    (storage_backend = 'local' and storage_bucket is null)
    or (storage_backend = 'r2' and storage_bucket is not null and storage_bucket in (
        'encore-photos', 'encore-friends-preview-photos', 'encore-commercial-photos'
    ))
);

create table if not exists public.encore_account_closure_requests (
    member_id uuid primary key references public.app_members(user_id) on delete cascade,
    requested_at timestamptz not null default now()
);

revoke all on public.encore_account_closure_requests from public;

commit;
