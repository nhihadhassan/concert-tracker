begin;

-- Likes, comments and shares on Activity posts. A post lives in one of two tables, so
-- post_id has no foreign key; post_author is kept so Aura can be counted without joining both.
create table public.encore_post_likes (
    post_id uuid not null,
    member_id uuid not null references public.app_members(user_id) on delete cascade,
    post_author uuid not null references public.app_members(user_id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (post_id, member_id)
);
create table public.encore_post_comments (
    id uuid primary key default gen_random_uuid(),
    post_id uuid not null,
    member_id uuid not null references public.app_members(user_id) on delete cascade,
    post_author uuid not null references public.app_members(user_id) on delete cascade,
    body text not null check (length(trim(body)) between 1 and 500),
    created_at timestamptz not null default now()
);
create table public.encore_post_shares (
    post_id uuid not null,
    member_id uuid not null references public.app_members(user_id) on delete cascade,
    post_author uuid not null references public.app_members(user_id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (post_id, member_id)
);
create index encore_post_comments_post_idx on public.encore_post_comments (post_id, created_at);
create index encore_post_likes_member_idx on public.encore_post_likes (member_id);
create index encore_post_likes_author_idx on public.encore_post_likes (post_author);

alter table public.encore_request_limits
    drop constraint if exists encore_request_limits_operation_check;
alter table public.encore_request_limits
    add constraint encore_request_limits_operation_check
        check (operation in ('upload', 'download', 'message', 'report', 'discovery', 'social'));

revoke all on public.encore_post_likes, public.encore_post_comments,
    public.encore_post_shares from public;

commit;
