begin;

-- Ratings and written reviews are shared with friends unless the member turns this off.
alter table public.encore_preferences
    add column if not exists show_reviews boolean not null default true;

-- Activity posts made for a member rather than by them. What was written is remembered so a post
-- the member later edits is left alone, and `paused` marks the ones the switch took down.
create table if not exists public.encore_auto_posts (
    post_id uuid primary key references public.friend_posts(id) on delete cascade,
    paused boolean not null default false,
    score numeric(5,2),
    review_text text
);
revoke all on public.encore_auto_posts from public;

commit;
