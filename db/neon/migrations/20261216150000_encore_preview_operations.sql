begin;

create table public.encore_moderation_decisions (
    subject_kind text not null check (subject_kind in ('activity', 'photo', 'room_message', 'chat_message')),
    subject_id uuid not null,
    moderator_id uuid not null references public.app_members(user_id),
    decision text not null check (decision in ('dismiss', 'remove')),
    decided_at timestamptz not null default now(),
    primary key (subject_kind, subject_id)
);

revoke all on public.encore_moderation_decisions from public;

commit;
