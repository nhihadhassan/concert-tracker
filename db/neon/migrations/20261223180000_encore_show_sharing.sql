begin;

-- Friends can see the shows a member attended unless the member turns this off.
alter table public.encore_preferences
    add column if not exists show_concerts boolean not null default true;

commit;
