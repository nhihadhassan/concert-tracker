begin;

-- Unread marks, and the public facts of a show sent into a chat.
alter table public.encore_chat_members
    add column if not exists last_read_at timestamptz;
alter table public.encore_chat_messages
    add column if not exists show jsonb;

-- People who already joined from a member's link become that member's friends,
-- the same as anyone who joins from now on.
with joined as (
    select l.created_by, l.member_id
    from public.encore_invite_links l
    join public.app_members c on c.user_id = l.created_by and c.is_active and c.deleted_at is null
    join public.app_members m on m.user_id = l.member_id and m.is_active and m.deleted_at is null
    where l.created_by <> l.member_id
      and exists (select 1 from public.auth_identities i where i.member_id = l.member_id)
)
insert into public.social_profiles (member_id, handle)
select p.user_id,
    coalesce(nullif(left(regexp_replace(lower(p.display_name), '[^a-z0-9]', '', 'g'), 16), ''),
        'friend') || '_' || substr(md5(gen_random_uuid()::text), 1, 6)
from public.app_members p
where p.user_id in (select created_by from joined union select member_id from joined)
on conflict (member_id) do nothing;

insert into public.friendships (first_member, second_member, requester, accepted_at)
select least(l.created_by, l.member_id), greatest(l.created_by, l.member_id), l.created_by, now()
from public.encore_invite_links l
join public.social_profiles a on a.member_id = l.created_by
join public.social_profiles b on b.member_id = l.member_id
where l.created_by <> l.member_id
  and exists (select 1 from public.auth_identities i where i.member_id = l.member_id)
  and not exists (
      select 1 from public.friend_controls x where x.blocked
        and x.member_id in (l.created_by, l.member_id)
        and x.other_member in (l.created_by, l.member_id)
  )
on conflict (first_member, second_member)
    do update set accepted_at = coalesce(friendships.accepted_at, now());

commit;
