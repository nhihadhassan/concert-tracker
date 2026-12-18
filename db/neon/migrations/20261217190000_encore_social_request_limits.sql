begin;

alter table if exists public.encore_media_request_limits rename to encore_request_limits;
alter table public.encore_request_limits
    drop constraint if exists encore_media_request_limits_operation_check;
alter table public.encore_request_limits
    drop constraint if exists encore_request_limits_operation_check;
alter table public.encore_request_limits
    add constraint encore_request_limits_operation_check
        check (operation in ('upload', 'download', 'message', 'report', 'discovery'));

commit;
