"""Private media prototypes for Encore's household and friends build."""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import io
import logging
import os
from pathlib import Path
from typing import Literal, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from fastapi.routing import APIRoute
from PIL import Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.formparsers import MultiPartException
from starlette.types import Message

from backend import encore_clip_compression, encore_photo_storage
from backend.account_data import AccountData
from backend.encore_request_limits import limit_requests, reserve_request
from backend.friends_routes import account
from backend.identity import PublicUser, current_user

router = APIRouter(prefix="/v1/encore/media", tags=["encore-media"])
PHOTO_LIMIT = 12
# iPhones save HDR and edited JPEGs with a second image inside, which Pillow reports as MPO.
PHOTO_FORMATS = {"JPEG", "MPO", "PNG", "WEBP", "HEIF"}
PHOTO_BYTES_LIMIT = 12_000_000
HOSTED_PHOTO_BYTES_LIMIT = 4_000_000
CLIP_BYTES_LIMIT = 50_000_000
CONCERT_QUOTA_BYTES = 100_000_000
ACCOUNT_QUOTA_BYTES = 2_000_000_000
CLIP_ACCOUNT_QUOTA_BYTES = 100_000_000
DEPLOYMENT_STORAGE_LIMIT_BYTES = 5_000_000_000
DEPLOYMENT_DAILY_DOWNLOAD_LIMIT_BYTES = 2_000_000_000
LEGACY_CONCERT = UUID(int=0)
PHOTO_PROFILES = {"compact": (1600, 78), "high": (2400, 88)}
register_heif_opener()
MEDIA_ROOT = Path(os.getenv("ENCORE_MEDIA_DIR", "data/encore-media")).resolve()


class MediaTransferRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def bounded_transfer(request: Request):
            if request.method == "GET":
                await run_in_threadpool(reserve_request, request, "download")
                return await handle(request)

            await run_in_threadpool(reserve_request, request, "upload")
            upload_limit = (
                CONCERT_QUOTA_BYTES if self.path.endswith("/clips") else _photo_upload_limit()
            )
            body_limit = upload_limit + 64_000  # File bytes plus the multipart fields.
            too_large = f"Upload must be {upload_limit // 1_000_000} MB or smaller"
            content_length = request.headers.get("content-length")
            if content_length is not None:
                try:
                    declared = int(content_length)
                except ValueError as exc:
                    raise HTTPException(400, "Invalid upload size") from exc
                if declared > body_limit:
                    raise HTTPException(413, too_large)
            received = 0

            async def receive() -> Message:
                nonlocal received
                message = await request.receive()
                received += len(message.get("body", b""))
                if received > body_limit:
                    # Let Starlette close any partially written multipart files.
                    raise MultiPartException(too_large)
                return message

            try:
                return await handle(Request(request.scope, receive))
            except StarletteHTTPException as exc:
                if received > body_limit:
                    raise HTTPException(413, too_large) from exc
                raise

        return bounded_transfer


transfer_router = APIRouter(route_class=MediaTransferRoute)


class MediaItem(BaseModel):
    id: UUID
    kind: Literal["recap_photo", "seat_view", "clip"]
    audience: Literal["private", "friends"]
    caption: str
    created_at: str
    status: str
    size_bytes: int
    mime_type: str
    concert_id: Optional[UUID] = None
    venue: Optional[str] = None
    section: Optional[str] = None
    row: Optional[str] = None
    configuration: Optional[str] = None
    obstruction: Optional[str] = None
    is_mine: bool = False


class ReportWrite(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


class AudienceWrite(BaseModel):
    audience: Literal["private", "friends"]


logger = logging.getLogger(__name__)


def _profile_photo_table_exists(connection) -> bool:
    row = connection.execute(
        "select to_regclass('public.encore_profile_photos') as table_name"
    ).fetchone()
    return row["table_name"] is not None


def _is_profile_photo(connection, media_id: UUID) -> bool:
    return (
        _profile_photo_table_exists(connection)
        and connection.execute(
            "select 1 from public.encore_profile_photos where media_id = %s", (media_id,)
        ).fetchone()
        is not None
    )


@router.get("/capabilities")
def media_capabilities(
    user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    photo_backend = _photo_backend()
    clips = _filesystem_available() and _enabled_for_household(
        user, "ENCORE_HOUSEHOLD_CLIPS_ENABLED"
    )
    with rest._connection() as connection:
        profile_photos = photo_backend is not None and _profile_photo_table_exists(connection)
    return {
        "recaps": photo_backend is not None,
        "seat_views": (
            photo_backend is not None and _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED")
        ),
        "clips": clips,
        "profile_photos": profile_photos,
        "clip_compression": clips and encore_clip_compression.available(),
        "storage_mode": {
            "r2": "cloudflare-r2",
            "local": "local-private-filesystem",
        }.get(photo_backend, "unavailable"),
        "photo_upload_bytes": _photo_upload_limit(),
        "recap_photos": PHOTO_LIMIT,
        "clip_upload_bytes": CONCERT_QUOTA_BYTES,
        "clip_original_bytes": CLIP_BYTES_LIMIT,
        "concert_bytes": CONCERT_QUOTA_BYTES,
        "account_bytes": ACCOUNT_QUOTA_BYTES,
    }


def _enabled_for_household(user: PublicUser, feature: str) -> bool:
    return (
        os.getenv(feature, "").strip().lower() == "true"
        and os.getenv("ENCORE_HOUSEHOLD_LIBRARY_ID", "").strip() == str(user.library_id)
        and bool(user.library_id)
    )


def _storage_path(media_id: UUID) -> Path:
    return MEDIA_ROOT / f"{media_id.hex}.bin"


def _filesystem_available() -> bool:
    return not any(
        os.getenv(name, "").strip()
        for name in (
            "VERCEL",
            "VERCEL_ENV",
            "AWS_LAMBDA_FUNCTION_NAME",
            "FUNCTIONS_WORKER_RUNTIME",
        )
    )


def _require_filesystem_storage() -> None:
    if not _filesystem_available():
        raise HTTPException(
            503, "Private filesystem media storage is unavailable in this deployment"
        )


def _photo_backend() -> Optional[str]:
    if encore_photo_storage.configured():
        return "r2" if encore_photo_storage.available() else None
    return "local" if _filesystem_available() else None


def _require_photo_backend() -> str:
    backend = _photo_backend()
    if backend is None:
        raise HTTPException(503, "Private photo storage is unavailable in this deployment")
    return backend


def _photo_upload_limit() -> int:
    return PHOTO_BYTES_LIMIT if _filesystem_available() else HOSTED_PHOTO_BYTES_LIMIT


def _write_media(media_id: UUID, content: bytes) -> None:
    MEDIA_ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(MEDIA_ROOT, 0o700)
    descriptor = os.open(_storage_path(media_id), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as media_file:
        media_file.write(content)


def _record(row) -> MediaItem:
    return MediaItem(
        id=row["id"],
        kind=row["kind"],
        audience=row["audience"],
        caption=row["caption"],
        created_at=row["created_at"].isoformat(),
        status=row["status"],
        size_bytes=row["size_bytes"],
        mime_type=row["mime_type"],
        concert_id=row["concert_id"],
        venue=row["venue"],
        section=row["section"],
        row=row["seat_row"],
        configuration=row["configuration"],
        obstruction=row["obstruction"],
        is_mine=row.get("is_mine", False),
    )


def _visible(
    connection, user: PublicUser, media_id: UUID, *, allow_pending=False, allow_profile=False
):
    row = connection.execute(
        """
        select m.* from public.encore_media m
        where m.id = %s and m.deleted_at is null
          and exists (select 1 from public.app_members owner
                      where owner.user_id = m.owner_id and owner.is_active
                          and owner.deleted_at is null)
          and (m.status = 'available' or (
            %s and m.status = 'pending_review' and m.kind = 'seat_view'
          ))
          and (m.owner_id = %s or (
            m.kind in ('seat_view', 'clip') and m.library_id = %s
          ) or (
            m.kind = 'recap_photo' and m.audience = 'friends' and exists (
              select 1 from public.friendships f
              where f.first_member = least(m.owner_id, %s::uuid)
                and f.second_member = greatest(m.owner_id, %s::uuid)
                and f.accepted_at is not null
            ) and not exists (
              select 1 from public.friend_controls b where b.blocked and (
                (b.member_id = %s and b.other_member = m.owner_id)
                or (b.member_id = m.owner_id and b.other_member = %s)
              )
            )
          ))
        """,
        (
            media_id,
            allow_pending,
            user.user_id,
            user.library_id,
            user.user_id,
            user.user_id,
            user.user_id,
            user.user_id,
        ),
    ).fetchone()
    if row is None or (
        _is_profile_photo(connection, media_id)
        and (not allow_profile or row["owner_id"] != user.user_id)
    ):
        raise HTTPException(404, "Media not found")
    if row["kind"] == "seat_view" and not _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED"):
        raise HTTPException(404, "Media not found")
    if row["kind"] == "clip" and not _enabled_for_household(user, "ENCORE_HOUSEHOLD_CLIPS_ENABLED"):
        raise HTTPException(404, "Media not found")
    return row


def _prepare_photo(upload: UploadFile, profile: str) -> bytes:
    limit = _photo_upload_limit()
    payload = upload.file.read(limit + 1)
    if len(payload) > limit:
        raise HTTPException(413, f"Photos must be {limit // 1_000_000} MB or smaller")
    try:
        with Image.open(io.BytesIO(payload)) as source:
            if source.format not in PHOTO_FORMATS:
                raise HTTPException(415, "Use a JPEG, HEIC, PNG, or WebP photo")
            if source.width * source.height > 40_000_000:
                raise HTTPException(413, "Photo dimensions must be 40 megapixels or smaller")
            image = ImageOps.exif_transpose(source).convert("RGB")
            image.info.clear()
            image.getexif().clear()
            edge, quality = PHOTO_PROFILES[profile]
            image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=quality, optimize=True)
            content = output.getvalue()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise HTTPException(415, "This image could not be processed") from exc
    if len(content) > HOSTED_PHOTO_BYTES_LIMIT:
        raise HTTPException(413, "Choose Compact photo quality and try again")
    return content


def _assert_concert(rest: AccountData, concert_id: UUID) -> None:
    try:
        rest._require("concerts", id=concert_id)
    except Exception as exc:
        raise HTTPException(404, "Concert not found in this library") from exc


def _save(
    connection,
    *,
    media_id,
    user,
    kind,
    audience,
    caption,
    concert_id,
    mime_type,
    size_bytes,
    consent_scope,
    metadata,
    storage_backend="local",
    storage_bucket=None,
):
    connection.execute(
        """
        insert into public.encore_media
          (id, library_id, owner_id, concert_id, kind, audience, caption, storage_key,
           mime_type, size_bytes, consented_at, consent_scope, venue, section, seat_row,
               configuration,
           obstruction, status, storage_backend, storage_bucket)
        values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(),
                %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (
            media_id,
            user.library_id,
            user.user_id,
            concert_id,
            kind,
            audience,
            caption,
            encore_photo_storage.object_key(media_id) if storage_backend == "r2" else media_id.hex,
            mime_type,
            size_bytes,
            consent_scope,
            metadata.get("venue"),
            metadata.get("section"),
            metadata.get("row"),
            metadata.get("configuration"),
            metadata.get("obstruction"),
            metadata.get("status", "available"),
            storage_backend,
            storage_bucket,
        ),
    )


def _lock_quota(connection, owner_id: UUID, concert_id: Optional[UUID]) -> None:
    connection.execute(
        "select pg_advisory_xact_lock(hashtextextended('encore-media-storage:total', 0))"
    )
    connection.execute(
        "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
        (f"encore-media-owner:{owner_id}",),
    )
    if concert_id is not None:
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"encore-media-concert:{concert_id}",),
        )


def _check_quota(
    connection, owner_id: UUID, concert_id: Optional[UUID], addition: int, *, clip: bool = False
) -> None:
    _lock_quota(connection, owner_id, concert_id)
    usage = connection.execute(
        """
        select
          (select coalesce(sum(size_bytes), 0) from public.encore_media
           where deleted_at is null) as deployment_used,
          (select coalesce(sum(size_bytes), 0) from public.encore_media
           where owner_id = %s and deleted_at is null) as account_used,
          (select coalesce(sum(size_bytes), 0) from public.encore_media
           where concert_id = %s and deleted_at is null) as concert_used,
          (select coalesce(sum(size_bytes), 0) from public.encore_media
           where owner_id = %s and kind = 'clip' and deleted_at is null) as clip_used
        """,
        (owner_id, concert_id, owner_id),
    ).fetchone()
    if usage["account_used"] + addition > ACCOUNT_QUOTA_BYTES:
        raise HTTPException(413, "Your 2 GB Encore storage limit has been reached")
    if usage["concert_used"] + addition > CONCERT_QUOTA_BYTES:
        raise HTTPException(413, "This concert has reached its 100 MB storage limit")
    if clip and usage["clip_used"] + addition > CLIP_ACCOUNT_QUOTA_BYTES:
        raise HTTPException(413, "You reached the household clip experiment's 100 MB limit")
    if usage["deployment_used"] + addition > DEPLOYMENT_STORAGE_LIMIT_BYTES:
        raise HTTPException(413, "Encore media storage is full. Remove an upload to free space.")


def _reserve_download(connection, member_id: UUID, row) -> None:
    concert_id = row["concert_id"] or LEGACY_CONCERT
    size = row["size_bytes"]
    connection.execute(
        "select pg_advisory_xact_lock(hashtextextended('encore-media-download:total', 0))"
    )
    usage = connection.execute(
        """
        select today.usage_day, coalesce(sum(u.size_bytes), 0) as deployment_used,
               coalesce(sum(u.size_bytes) filter (where u.member_id = %s), 0) as account_used,
               coalesce(sum(u.size_bytes) filter (
                   where u.member_id = %s and u.concert_id = %s
               ), 0) as concert_used
        from (select (statement_timestamp() at time zone 'UTC')::date as usage_day) today
        left join public.encore_media_download_usage u on u.usage_day = today.usage_day
        group by today.usage_day
        """,
        (member_id, member_id, concert_id),
    ).fetchone()
    if (
        usage["account_used"] + size > ACCOUNT_QUOTA_BYTES
        or usage["concert_used"] + size > CONCERT_QUOTA_BYTES
    ):
        raise HTTPException(429, "Daily media download limit reached. It resets at midnight UTC.")
    if usage["deployment_used"] + size > DEPLOYMENT_DAILY_DOWNLOAD_LIMIT_BYTES:
        raise HTTPException(429, "Encore reached its daily media limit. It resets at midnight UTC.")
    connection.execute(
        """
        insert into public.encore_media_download_usage as usage
            (member_id, concert_id, usage_day, size_bytes)
        values (%s, %s, %s, %s)
        on conflict (member_id, concert_id) do update
        set usage_day = excluded.usage_day,
            size_bytes = excluded.size_bytes +
                case when usage.usage_day = excluded.usage_day then usage.size_bytes else 0 end
        """,
        (member_id, concert_id, usage["usage_day"], size),
    )


def _write_photo(media_id: UUID, content: bytes, storage_bucket: Optional[str]) -> None:
    if storage_bucket is not None:
        encore_photo_storage.store(media_id, content, storage_bucket)
    else:
        _write_media(media_id, content)


@router.get("")
def list_media(
    concert_id: Optional[UUID] = None,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        exclude_profile = (
            "and not exists (select 1 from public.encore_profile_photos p where p.media_id = m.id)"
            if _profile_photo_table_exists(connection)
            else ""
        )
        rows = connection.execute(
            f"""
                select m.* from public.encore_media m
                where m.deleted_at is null
                  {exclude_profile}
                  and (m.status = 'available' or (m.status = 'rejected' and m.owner_id = %s))
                  and exists (select 1 from public.app_members owner
                              where owner.user_id = m.owner_id and owner.is_active
                                  and owner.deleted_at is null)
                  and (m.owner_id = %s or (
                    m.kind in ('seat_view', 'clip') and m.library_id = %s
                  ) or (
                    m.kind = 'recap_photo' and m.audience = 'friends' and exists (
                      select 1 from public.friendships f
                      where f.first_member = least(m.owner_id, %s::uuid)
                        and f.second_member = greatest(m.owner_id, %s::uuid)
                        and f.accepted_at is not null
                    ) and not exists (
                      select 1 from public.friend_controls b where b.blocked and (
                        (b.member_id = %s and b.other_member = m.owner_id)
                        or (b.member_id = m.owner_id and b.other_member = %s)
                      )
                    )
                  )) and (%s::uuid is null or m.concert_id = %s)
                order by m.created_at desc limit 100
                """,
            (
                user.user_id,
                user.user_id,
                user.library_id,
                user.user_id,
                user.user_id,
                user.user_id,
                user.user_id,
                concert_id,
                concert_id,
            ),
        ).fetchall()
        rows = [
            {
                **row,
                "concert_id": (
                    row["concert_id"]
                    if row["concert_id"] is None
                    or connection.execute(
                        "select 1 from public.library_concerts where concert_id = %s "
                        "and library_id = %s",
                        (row["concert_id"], user.library_id),
                    ).fetchone()
                    else None
                ),
                "is_mine": row["owner_id"] == user.user_id,
            }
            for row in rows
            if (
                row["kind"] != "seat_view"
                or _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED")
            )
            and (
                row["kind"] != "clip"
                or _enabled_for_household(user, "ENCORE_HOUSEHOLD_CLIPS_ENABLED")
            )
        ]
        return [_record(row) for row in rows]


@transfer_router.post("/recaps", response_model=MediaItem)
def upload_recap_photo(
    concert_id: UUID = Form(...),
    audience: Literal["private", "friends"] = Form("private"),
    caption: str = Form("", max_length=500),
    consent: bool = Form(...),
    quality: Literal["compact", "high"] = Form("high"),
    upload: UploadFile = File(...),
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    storage_backend = _require_photo_backend()
    storage_bucket = encore_photo_storage.bucket() if storage_backend == "r2" else None
    if not consent:
        raise HTTPException(400, "Confirm that you have permission to share this photo")
    _assert_concert(rest, concert_id)
    content = _prepare_photo(upload, quality)
    media_id = uuid4()
    with rest._connection() as connection:
        _check_quota(connection, user.user_id, concert_id, len(content))
        count = connection.execute(
            "select count(*) as count from public.encore_media where owner_id = %s "
            "and concert_id = %s and kind = 'recap_photo' and deleted_at is null",
            (user.user_id, concert_id),
        ).fetchone()["count"]
        if count >= PHOTO_LIMIT:
            raise HTTPException(409, f"A recap can contain up to {PHOTO_LIMIT} photos")
        _save(
            connection,
            media_id=media_id,
            user=user,
            kind="recap_photo",
            audience=audience,
            caption=caption.strip(),
            concert_id=concert_id,
            mime_type="image/jpeg",
            storage_backend=storage_backend,
            storage_bucket=storage_bucket,
            size_bytes=len(content),
            consent_scope="photo_share",
            metadata={},
        )
        row = connection.execute(
            "select * from public.encore_media where id = %s", (media_id,)
        ).fetchone()
        item = _record(row)
        _write_photo(media_id, content, storage_bucket)
    return item


@transfer_router.post("/seat-views", response_model=MediaItem)
def submit_seat_view(
    concert_id: UUID = Form(...),
    venue: str = Form(..., max_length=200),
    section: str = Form(..., max_length=100),
    row_label: str = Form("", max_length=50),
    configuration: str = Form(..., max_length=200),
    obstruction: str = Form("", max_length=300),
    consent: bool = Form(...),
    quality: Literal["compact", "high"] = Form("high"),
    upload: UploadFile = File(...),
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    storage_backend = _require_photo_backend()
    storage_bucket = encore_photo_storage.bucket() if storage_backend == "r2" else None
    if not _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED"):
        raise HTTPException(404, "Seat views are not enabled for this household")
    if not consent:
        raise HTTPException(400, "Confirm that you have permission to submit this seat view")
    _assert_concert(rest, concert_id)
    content = _prepare_photo(upload, quality)
    media_id = uuid4()
    with rest._connection() as connection:
        _check_quota(connection, user.user_id, concert_id, len(content))
        _save(
            connection,
            media_id=media_id,
            user=user,
            kind="seat_view",
            audience="private",
            caption="",
            concert_id=concert_id,
            mime_type="image/jpeg",
            storage_backend=storage_backend,
            storage_bucket=storage_bucket,
            size_bytes=len(content),
            consent_scope="seat_photo_submission",
            metadata={
                "venue": venue.strip(),
                "section": section.strip(),
                "row": row_label.strip(),
                "configuration": configuration.strip(),
                "obstruction": obstruction.strip(),
                "status": "pending_review",
            },
        )
        row = connection.execute(
            "select * from public.encore_media where id = %s", (media_id,)
        ).fetchone()
        item = _record(row)
        _write_photo(media_id, content, storage_bucket)
    return item


@transfer_router.post("/clips", response_model=MediaItem)
def upload_clip(
    concert_id: UUID = Form(...),
    caption: str = Form("", max_length=500),
    recording_consent: bool = Form(...),
    publication_consent: bool = Form(...),
    quality: Literal["original", "720p", "1080p"] = Form("original"),
    upload: UploadFile = File(...),
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _require_filesystem_storage()
    if not _enabled_for_household(user, "ENCORE_HOUSEHOLD_CLIPS_ENABLED"):
        raise HTTPException(404, "Household clips are not enabled")
    if not recording_consent or not publication_consent:
        raise HTTPException(400, "Confirm recording and household publication consent")
    _assert_concert(rest, concert_id)
    limit = CLIP_BYTES_LIMIT if quality == "original" else CONCERT_QUOTA_BYTES
    content = upload.file.read(limit + 1)
    if len(content) > limit:
        raise HTTPException(413, f"Clips must be {limit // 1_000_000} MB or smaller")
    mime_type = upload.content_type
    if content[4:8] == b"ftyp" and (
        mime_type == "video/mp4" or (quality != "original" and mime_type == "video/quicktime")
    ):
        container = "mov"
    elif mime_type == "video/webm" and content.startswith(b"\x1a\x45\xdf\xa3"):
        container = "matroska"
    else:
        raise HTTPException(415, "Use an MP4 or WebM clip, or compress a QuickTime clip")
    if quality != "original":
        content = encore_clip_compression.compress(
            content, container, int(quality[:-1]), CLIP_BYTES_LIMIT
        )
        mime_type = "video/mp4"
    media_id = uuid4()
    with rest._connection() as connection:
        _check_quota(connection, user.user_id, concert_id, len(content), clip=True)
        _save(
            connection,
            media_id=media_id,
            user=user,
            kind="clip",
            audience="private",
            caption=caption.strip(),
            concert_id=concert_id,
            mime_type=mime_type,
            size_bytes=len(content),
            consent_scope="recording_and_household_share",
            metadata={},
        )
        _write_media(media_id, content)
        row = connection.execute(
            "select * from public.encore_media where id = %s", (media_id,)
        ).fetchone()
    return _record(row)


@transfer_router.get("/{media_id}/content")
def get_content(
    media_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    with rest._connection() as connection:
        row = _visible(
            connection,
            user,
            media_id,
            allow_profile=True,
            allow_pending=(
                user.role == "owner" and _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED")
            ),
        )
        maximum = CLIP_BYTES_LIMIT if row["kind"] == "clip" else PHOTO_BYTES_LIMIT
        size = row["size_bytes"]
        if size > maximum:
            raise HTTPException(413, "This media file exceeds the download size limit")
        if row["storage_backend"] == "r2":
            if (
                not encore_photo_storage.available()
                or encore_photo_storage.bucket() != row["storage_bucket"]
            ):
                raise HTTPException(503, "Encore photo storage is unavailable")
        else:
            _require_filesystem_storage()
        _reserve_download(connection, user.user_id, row)
    # Commit the admitted bytes before contacting storage so reads cannot hold the shared lock.
    if row["storage_backend"] == "r2":
        content = encore_photo_storage.read(media_id, size, row["storage_bucket"])
    else:
        try:
            with _storage_path(media_id).open("rb") as file:
                content = file.read(size + 1)
        except FileNotFoundError as exc:
            raise HTTPException(404, "Media is no longer available") from exc
        if len(content) != size:
            raise HTTPException(503, "Media size does not match its saved record")
    return Response(
        content,
        media_type=row["mime_type"],
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/{media_id}")
def remove_media(
    media_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    with rest._connection() as connection:
        row = connection.execute(
            "select storage_backend, storage_bucket, concert_id from public.encore_media "
            "where id = %s and owner_id = %s and deleted_at is null",
            (media_id, user.user_id),
        ).fetchone()
        if row is None or _is_profile_photo(connection, media_id):
            raise HTTPException(404, "Media not found")
        _lock_quota(connection, user.user_id, row["concert_id"])
        deleted = connection.execute(
            "update public.encore_media set deleted_at = now(), status = 'deleted' "
            "where id = %s and owner_id = %s and deleted_at is null returning id",
            (media_id, user.user_id),
        ).fetchone()
        if deleted is None:
            raise HTTPException(404, "Media not found")
        if row["storage_backend"] == "r2":
            encore_photo_storage.delete(media_id, row["storage_bucket"])
        else:
            _require_filesystem_storage()
            _storage_path(media_id).unlink(missing_ok=True)
    return {"removed": True}


@router.put("/{media_id}/audience")
def update_audience(
    media_id: UUID,
    payload: AudienceWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        if _is_profile_photo(connection, media_id):
            raise HTTPException(404, "Media not found")
        row = connection.execute(
            "update public.encore_media set audience = %s where id = %s and owner_id = %s "
            "and kind = 'recap_photo' and deleted_at is null returning id",
            (payload.audience, media_id, user.user_id),
        ).fetchone()
    if row is None:
        raise HTTPException(404, "Recap photo not found")
    return {"audience": payload.audience}


@router.post("/{media_id}/report", dependencies=[Depends(limit_requests("report"))])
def report_media(
    media_id: UUID,
    payload: ReportWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        _visible(connection, user, media_id)
        connection.execute(
            "insert into public.encore_media_reports (reporter_id, media_id, reason) "
            "values (%s, %s, %s) on conflict (reporter_id, media_id) do update "
            "set reason = excluded.reason, created_at = now()",
            (user.user_id, media_id, payload.reason.strip()),
        )
    return {"reported": True}


@router.get("/seat-views/review-queue", response_model=list[MediaItem])
def seat_view_review_queue(
    user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    if not _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED") or user.role != "owner":
        raise HTTPException(404, "Seat view review is unavailable")
    with rest._connection() as connection:
        rows = connection.execute(
            "select * from public.encore_media where library_id = %s and kind = 'seat_view' "
            "and status = 'pending_review' and deleted_at is null order by created_at",
            (user.library_id,),
        ).fetchall()
    return [_record(row) for row in rows]


@router.get("/profile-photos")
def list_profile_photos(
    user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    with rest._connection() as connection:
        if not _profile_photo_table_exists(connection):
            return {"avatar": None, "banner": None, "available": False}
        rows = connection.execute(
            "select p.slot, p.media_id from public.encore_profile_photos p "
            "join public.encore_media m on m.id = p.media_id "
            "where p.owner_id = %s and m.deleted_at is null and m.status = 'available'",
            (user.user_id,),
        ).fetchall()
    result = {"avatar": None, "banner": None, "available": _photo_backend() is not None}
    for row in rows:
        result[row["slot"]] = str(row["media_id"])
    return result


@transfer_router.post("/profile-photos/{slot}")
def upload_profile_photo(
    slot: Literal["avatar", "banner"],
    upload: UploadFile = File(...),
    quality: Literal["compact", "high"] = Form("high"),
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    backend = _require_photo_backend()
    bucket = encore_photo_storage.bucket() if backend == "r2" else None
    content = _prepare_photo(upload, quality)
    media_id = uuid4()
    wrote_photo = False
    try:
        with rest._connection() as connection:
            if not _profile_photo_table_exists(connection):
                raise HTTPException(503, "Profile photo storage is unavailable")
            connection.execute(
                "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
                (f"encore-profile-photo:{user.user_id}:{slot}",),
            )
            old = connection.execute(
                "select m.id, m.size_bytes, m.storage_backend, m.storage_bucket "
                "from public.encore_profile_photos p join public.encore_media m on m.id=p.media_id "
                "where p.owner_id=%s and p.slot=%s and m.deleted_at is null for update of p, m",
                (user.user_id, slot),
            ).fetchone()
            _check_quota(
                connection, user.user_id, None, len(content) - (old["size_bytes"] if old else 0)
            )
            _save(
                connection,
                media_id=media_id,
                user=user,
                kind="recap_photo",
                audience="private",
                caption="",
                concert_id=None,
                mime_type="image/jpeg",
                size_bytes=len(content),
                consent_scope="photo_share",
                metadata={},
                storage_backend=backend,
                storage_bucket=bucket,
            )
            _write_photo(media_id, content, bucket)
            wrote_photo = True
            connection.execute(
                "insert into public.encore_profile_photos(owner_id, slot, media_id) "
                "values (%s,%s,%s) "
                "on conflict(owner_id,slot) do update set media_id=excluded.media_id",
                (user.user_id, slot, media_id),
            )
            if old:
                connection.execute(
                    "update public.encore_media set deleted_at=now(), status='deleted' where id=%s",
                    (old["id"],),
                )
    except Exception:
        if wrote_photo:
            _cleanup_profile_photo(media_id, bucket)
        raise
    if old:
        _cleanup_profile_photo(old["id"], old["storage_bucket"])
    return {"id": str(media_id), "slot": slot}


def _cleanup_profile_photo(media_id: UUID, bucket: Optional[str]) -> None:
    try:
        if bucket is not None:
            encore_photo_storage.delete(media_id, bucket)
        else:
            _require_filesystem_storage()
            _storage_path(media_id).unlink(missing_ok=True)
    except (HTTPException, OSError):
        logger.warning("Could not clean up an Encore profile photo %s", media_id)


@transfer_router.delete("/profile-photos/{slot}")
def remove_profile_photo(
    slot: Literal["avatar", "banner"],
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        if not _profile_photo_table_exists(connection):
            raise HTTPException(503, "Profile photo storage is unavailable")
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"encore-profile-photo:{user.user_id}:{slot}",),
        )
        old = connection.execute(
            "delete from public.encore_profile_photos where owner_id=%s and slot=%s "
            "returning media_id",
            (user.user_id, slot),
        ).fetchone()
        if old is None:
            return {"removed": False}
        media = connection.execute(
            "select storage_bucket from public.encore_media where id=%s for update",
            (old["media_id"],),
        ).fetchone()
        connection.execute(
            "update public.encore_media set deleted_at=now(), status='deleted' where id=%s",
            (old["media_id"],),
        )
    _cleanup_profile_photo(old["media_id"], media["storage_bucket"])
    return {"removed": True}


@router.post("/seat-views/{media_id}/review/{decision}")
def review_seat_view(
    media_id: UUID,
    decision: Literal["approve", "reject"],
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    if not _enabled_for_household(user, "ENCORE_SEAT_VIEWS_ENABLED") or user.role != "owner":
        raise HTTPException(404, "Seat view review is unavailable")
    next_status = "available" if decision == "approve" else "rejected"
    with rest._connection() as connection:
        row = connection.execute(
            "update public.encore_media set status = %s where id = %s and library_id = %s "
            "and kind = 'seat_view' and status = 'pending_review' and deleted_at is null "
            "returning id",
            (next_status, media_id, user.library_id),
        ).fetchone()
    if row is None:
        raise HTTPException(404, "Seat view not found")
    return {"status": next_status}


router.include_router(transfer_router)
