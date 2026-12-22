begin;

-- A follow gives access only once the author approves it. Follows made before this rule
-- start as requests, so nobody keeps access that the author never agreed to.
alter table public.encore_follows add column approved_at timestamptz;

commit;
