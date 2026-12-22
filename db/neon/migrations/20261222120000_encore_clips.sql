begin;

-- Clips now live in the private R2 bucket, can be shared with friends, and wait as
-- 'uploading' until Encore has checked the file. Only check constraints change here.
do $$
declare
    old record;
begin
    for old in
        select conname from pg_constraint
        where conrelid = 'public.encore_media'::regclass and contype = 'c' and (
            conname in (
                'encore_media_status_check', 'encore_media_consent_scope_check',
                'encore_media_clip_shared_check'
            )
            -- The two rules that kept clips private and on the local disk have generated names.
            or (pg_get_constraintdef(oid) like '%kind%<>%clip%audience%private%'
                and pg_get_constraintdef(oid) not like '%seat_view%')
            or pg_get_constraintdef(oid) like '%storage_backend%<>%r2%kind%'
        )
    loop
        execute format('alter table public.encore_media drop constraint %I', old.conname);
    end loop;
end $$;

alter table public.encore_media
    add constraint encore_media_status_check check (
        status in ('uploading', 'pending_review', 'available', 'rejected', 'deleted')
    ),
    add constraint encore_media_consent_scope_check check (consent_scope in (
        'photo_share', 'seat_photo_submission', 'recording_and_household_share', 'clip_share'
    )),
    -- Consent for an older clip covered one household only, so it can never go to friends.
    add constraint encore_media_clip_shared_check check (
        kind <> 'clip' or audience = 'private' or consent_scope = 'clip_share'
    );

commit;
