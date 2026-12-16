begin;

create table if not exists public.auth_enrollments (
    id uuid primary key default gen_random_uuid(),
    member_id uuid not null references public.app_members(user_id),
    expires_at timestamptz not null,
    used_at timestamptz
);
revoke all on public.auth_enrollments from public;

commit;
