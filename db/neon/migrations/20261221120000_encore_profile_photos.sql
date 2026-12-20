begin;

create table if not exists public.encore_profile_photos (
    owner_id uuid not null references public.app_members(user_id) on delete cascade,
    slot text not null check (slot in ('avatar', 'banner')),
    media_id uuid not null unique references public.encore_media(id),
    created_at timestamptz not null default now(),
    primary key (owner_id, slot)
);

revoke all on public.encore_profile_photos from public;

commit;
