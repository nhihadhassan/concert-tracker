begin;

-- One link invites one person. Only a hash of its secret is kept, so the table cannot be
-- used to rebuild a link. Removing the member removes the link, so it can never be reused.
create table public.encore_invite_links (
    id uuid primary key default gen_random_uuid(),
    token_hash text not null unique check (length(token_hash) = 64),
    created_by uuid not null references public.app_members(user_id) on delete cascade,
    display_name text not null check (length(trim(display_name)) between 1 and 80),
    member_id uuid unique references public.app_members(user_id) on delete cascade,
    clerk_invitation_id text,
    attempts int not null default 0,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null default now() + interval '7 days'
);
revoke all on public.encore_invite_links from public;

commit;
