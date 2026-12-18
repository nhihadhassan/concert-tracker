begin;

create table if not exists public.encore_media_request_limits (
    member_id uuid not null references public.app_members(user_id) on delete cascade,
    operation text not null check (operation in ('upload', 'download')),
    window_start timestamptz not null,
    requests integer not null check (requests > 0),
    primary key (member_id, operation)
);

revoke all on public.encore_media_request_limits from public;

commit;
