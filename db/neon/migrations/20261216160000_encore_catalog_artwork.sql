begin;

alter table public.encore_performances add column artwork_url text;

commit;
