begin;

create table if not exists public.history_imports (
    id uuid primary key,
    library_id uuid not null references public.libraries(id),
    member_id uuid not null references public.app_members(user_id),
    source_name text not null,
    source_timezone text,
    status text not null check (status in ('preview', 'imported', 'undone')),
    preview_rows jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    committed_at timestamptz,
    undone_at timestamptz,
    imported_count integer not null default 0,
    skipped_count integer not null default 0,
    commit_choices jsonb not null default '{}'::jsonb
);
create index if not exists history_imports_member_idx
    on public.history_imports(member_id, created_at desc);

create table if not exists public.history_import_entries (
    import_id uuid not null references public.history_imports(id),
    source_row integer not null,
    concert_id uuid not null references public.concerts(id),
    created_concert boolean not null,
    created_attendee boolean not null,
    concert_row_version integer not null,
    attendee_row_version integer not null,
    source_record_id text,
    raw_source jsonb not null,
    primary key (import_id, source_row)
);

revoke all on public.history_imports, public.history_import_entries from public;
commit;
