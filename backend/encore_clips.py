"""Short concert videos, uploaded from the browser straight to private storage."""

import logging
import struct
from collections.abc import Iterator
from typing import Literal, Union
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend import encore_media, encore_photo_storage
from backend.account_data import AccountData
from backend.encore_media import MediaItem
from backend.encore_request_limits import limit_requests
from backend.friends_routes import account
from backend.identity import PublicUser, current_user

router = APIRouter(prefix="/v1/encore/media/clips", tags=["encore-media"])
logger = logging.getLogger(__name__)
HEADER_BYTES = 1_000_000  # A 30-second clip describes itself in well under 100 KB.


class ClipStart(BaseModel):
    concert_id: UUID
    audience: Literal["private", "friends"] = "private"
    caption: str = Field("", max_length=500)
    consent: bool
    size_bytes: int = Field(gt=0)


class ClipUpload(BaseModel):
    id: UUID
    upload_url: str


class ClipPlayback(BaseModel):
    url: str
    download_url: str


def _boxes(content: bytes, start: int, end: int) -> Iterator[tuple[bytes, int, int]]:
    """Yield each MP4 box as its type and the range of its contents."""
    while start < end:
        size, kind = struct.unpack_from(">I4s", content, start)
        header = 8
        if size == 1:
            size, header = struct.unpack_from(">Q", content, start + 8)[0], 16
        if size < header or start + size > end:
            raise ValueError("Box does not fit")
        yield kind, start + header, start + size
        start += size


def _child(content: bytes, start: int, end: int, *path: bytes) -> tuple[int, int]:
    for name in path:
        start, end = next(
            (first, last) for kind, first, last in _boxes(content, start, end) if kind == name
        )
    return start, end


def check_clip(content: bytes, total: int) -> None:
    """Accept only what Encore's converter makes: a short H.264 and AAC MP4 without extra data.

    `content` is the start of a file that is `total` bytes long. Reading just the boxes is enough
    because everything that describes the video comes before the video itself.
    """
    try:
        top = list(_boxes(content, 0, total))
        if [kind for kind, _, _ in top if kind != b"free"] != [b"ftyp", b"moov", b"mdat"]:
            raise ValueError("Unexpected layout")
        _, start, end = next(box for box in top if box[0] == b"moov")
        movie = list(_boxes(content, start, end))
        # Phones keep the location and camera in udta and meta boxes.
        if {kind for kind, _, _ in movie} != {b"mvhd", b"trak"}:
            raise ValueError("Unexpected movie data")
        header, _ = _child(content, start, end, b"mvhd")
        scale, duration = struct.unpack_from(
            ">IQ" if content[header] else ">II", content, header + (20 if content[header] else 12)
        )
        formats = []
        for kind, first, last in movie:
            if kind != b"trak":
                continue
            if {name for name, _, _ in _boxes(content, first, last)} - {b"tkhd", b"edts", b"mdia"}:
                raise ValueError("Unexpected track data")
            table, _ = _child(content, first, last, b"mdia", b"minf", b"stbl", b"stsd")
            formats.append(content[table + 12 : table + 16])
        if sorted(formats) not in ([b"avc1"], [b"avc1", b"mp4a"]):
            raise ValueError("Unexpected formats")
    except (ValueError, struct.error, StopIteration, IndexError) as exc:
        raise HTTPException(415, "This video could not be processed") from exc
    if not scale or duration > (encore_media.CLIP_SECONDS + 1) * scale:
        raise HTTPException(413, f"Videos must be {encore_media.CLIP_SECONDS} seconds or shorter")


def _require_clips() -> None:
    if not encore_media.clips_enabled():
        raise HTTPException(404, "Video is not available")


def _discard(connection, media_id: UUID, bucket: str) -> None:
    connection.execute(
        "update public.encore_media set deleted_at = now(), status = 'deleted' where id = %s",
        (media_id,),
    )
    encore_photo_storage.delete(media_id, bucket, "clip")


def _discard_abandoned(rest: AccountData, owner_id: UUID) -> None:
    """Free the space held by uploads that never finished, such as a closed browser."""
    with rest._connection() as connection:
        rows = connection.execute(
            "select id, storage_bucket from public.encore_media where owner_id = %s "
            "and status = 'uploading' and deleted_at is null "
            "and created_at < now() - interval '30 minutes' for update skip locked",
            (owner_id,),
        ).fetchall()
        for row in rows:
            _discard(connection, row["id"], row["storage_bucket"])


@router.post(
    "",
    response_model=ClipUpload,
    dependencies=[Depends(_require_clips), Depends(limit_requests("upload"))],
)
def start_clip(
    payload: ClipStart,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    if not payload.consent:
        raise HTTPException(400, "Confirm that you have permission to share this video")
    limit = encore_media.CLIP_BYTES_LIMIT
    if payload.size_bytes > limit:
        raise HTTPException(413, f"Videos must be {limit // 1_000_000} MB or smaller")
    encore_media._assert_concert(rest, payload.concert_id)
    _discard_abandoned(rest, user.user_id)
    media_id, bucket = uuid4(), encore_photo_storage.bucket()
    with rest._connection() as connection:
        encore_media._check_quota(
            connection, user.user_id, payload.concert_id, payload.size_bytes, clip=True
        )
        count = connection.execute(
            "select count(*) as count from public.encore_media where owner_id = %s "
            "and concert_id = %s and kind = 'clip' and deleted_at is null",
            (user.user_id, payload.concert_id),
        ).fetchone()["count"]
        if count >= encore_media.CLIP_LIMIT:
            raise HTTPException(409, f"A show can have up to {encore_media.CLIP_LIMIT} videos")
        encore_media._save(
            connection,
            media_id=media_id,
            user=user,
            kind="clip",
            audience=payload.audience,
            caption=payload.caption.strip(),
            concert_id=payload.concert_id,
            mime_type="video/mp4",
            size_bytes=payload.size_bytes,
            consent_scope="clip_share",
            metadata={"status": "uploading"},
            storage_backend="r2",
            storage_bucket=bucket,
        )
    return ClipUpload(
        id=media_id,
        upload_url=encore_photo_storage.clip_upload_url(media_id, payload.size_bytes, bucket),
    )


@router.post(
    "/{media_id}/finish",
    response_model=MediaItem,
    dependencies=[Depends(_require_clips), Depends(limit_requests("upload"))],
)
def finish_clip(
    media_id: UUID,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    """Show a clip only after checking what was really uploaded."""
    find = (
        "select * from public.encore_media where id = %s and owner_id = %s and kind = 'clip' "
        "and status in ('uploading', 'available') and deleted_at is null"
    )
    with rest._connection() as connection:
        row = connection.execute(find, (media_id, user.user_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Media not found")
    if row["status"] == "uploading":
        problem: Union[HTTPException, None] = None
        try:
            content, total, etag = encore_photo_storage.read_clip_start(
                media_id, HEADER_BYTES, row["storage_bucket"]
            )
            if total != row["size_bytes"]:
                raise HTTPException(409, "The video did not finish uploading. Try again.")
            check_clip(content, total)
            encore_photo_storage.publish_clip(media_id, etag, row["storage_bucket"])
        except HTTPException as exc:
            if exc.status_code == 503:
                raise
            problem = exc
        with rest._connection() as connection:
            if problem is not None:
                _discard(connection, media_id, row["storage_bucket"])
            else:
                connection.execute(
                    "update public.encore_media set status = 'available' "
                    "where id = %s and status = 'uploading' and deleted_at is null",
                    (media_id,),
                )
                row = connection.execute(find, (media_id, user.user_id)).fetchone()
        if problem is not None:
            # Raising would roll the removal back with the rest of the request.
            return JSONResponse({"detail": problem.detail}, problem.status_code)
        if row is None:
            raise HTTPException(404, "Media not found")
    return encore_media._record({**row, "is_mine": True})


@router.get(
    "/{media_id}/playback",
    response_model=ClipPlayback,
    dependencies=[Depends(_require_clips), Depends(limit_requests("download"))],
)
def play_clip(
    media_id: UUID,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    """Give a viewer short-lived links, so video never passes through the API."""
    with rest._connection() as connection:
        row = encore_media._visible(connection, user, media_id)
    if row["kind"] != "clip" or row["storage_backend"] != "r2":
        raise HTTPException(404, "Media not found")
    bucket = row["storage_bucket"]
    return ClipPlayback(
        url=encore_photo_storage.clip_playback_url(media_id, bucket),
        download_url=encore_photo_storage.clip_playback_url(media_id, bucket, download=True),
    )
