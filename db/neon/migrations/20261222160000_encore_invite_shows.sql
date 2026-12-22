begin;

-- The shows the inviter chose to suggest to the person they invited. Nothing else
-- from the inviter's library is ever offered.
alter table public.encore_invite_links
    add column concert_ids uuid[] not null default '{}';

commit;
