"""Private R2 storage for Encore photos and clips."""

import logging
import os
import re
from contextlib import closing
from functools import lru_cache
from uuid import UUID

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import HTTPException

BUCKET = "encore-photos"
HOSTED_BUCKET = "encore-friends-preview-photos"
COMMERCIAL_BUCKET = "encore-commercial-photos"
ALLOWED_BUCKETS = {BUCKET, HOSTED_BUCKET, COMMERCIAL_BUCKET}
_SETTINGS = ("ENCORE_R2_ACCOUNT_ID", "ENCORE_R2_ACCESS_KEY_ID", "ENCORE_R2_SECRET_ACCESS_KEY")
logger = logging.getLogger(__name__)
CLIP_UPLOAD_SECONDS = 600
CLIP_PLAYBACK_SECONDS = 900  # Also the longest a link outlives a removed friend.


def configured() -> bool:
    return any(os.getenv(name, "").strip() for name in (*_SETTINGS, "ENCORE_R2_BUCKET"))


def available() -> bool:
    account, key, secret = _settings()
    return bool(re.fullmatch(r"[a-f0-9]{32}", account) and key and secret and bucket())


def bucket() -> str:
    selected = os.getenv("ENCORE_R2_BUCKET", "").strip() or BUCKET
    return selected if selected in ALLOWED_BUCKETS else ""


def _settings() -> tuple[str, str, str]:
    account, key, secret = (os.getenv(name, "").strip() for name in _SETTINGS)
    return account, key, secret


@lru_cache(maxsize=1)
def _client(account: str, key: str, secret: str):
    return boto3.client(
        "s3",
        endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
        region_name="auto",
        aws_access_key_id=key,
        aws_secret_access_key=secret,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
            connect_timeout=3,
            read_timeout=8,
            retries={"total_max_attempts": 2},
        ),
    )


def _storage(expected_bucket: str):
    if not available() or bucket() != expected_bucket:
        raise HTTPException(503, "Encore photo storage is unavailable")
    return _client(*_settings())


def object_key(media_id: UUID, kind: str = "recap_photo") -> str:
    return f"clips/{media_id.hex}.mp4" if kind == "clip" else f"photos/{media_id.hex}.jpg"


def _staging_key(media_id: UUID) -> str:
    return f"uploading/{media_id.hex}.mp4"


def clip_upload_url(media_id: UUID, size: int, storage_bucket: str) -> str:
    """Let one browser put one file of exactly this size and type."""
    return _storage(storage_bucket).generate_presigned_url(
        "put_object",
        Params={
            "Bucket": storage_bucket,
            "Key": _staging_key(media_id),
            "ContentType": "video/mp4",
            "ContentLength": size,
        },
        ExpiresIn=CLIP_UPLOAD_SECONDS,
    )


def clip_playback_url(media_id: UUID, storage_bucket: str, *, download: bool = False) -> str:
    params = {
        "Bucket": storage_bucket,
        "Key": object_key(media_id, "clip"),
        "ResponseContentType": "video/mp4",
        "ResponseCacheControl": f"private, max-age={CLIP_PLAYBACK_SECONDS}",
    }
    if download:
        params["ResponseContentDisposition"] = f'attachment; filename="encore-{media_id}.mp4"'
    return _storage(storage_bucket).generate_presigned_url(
        "get_object", Params=params, ExpiresIn=CLIP_PLAYBACK_SECONDS
    )


def read_clip_start(media_id: UUID, length: int, storage_bucket: str) -> tuple[bytes, int, str]:
    """Return the first bytes of a clip and its full size, or 404 when nothing was uploaded."""
    try:
        result = _storage(storage_bucket).get_object(
            Bucket=storage_bucket,
            Key=_staging_key(media_id),
            Range=f"bytes=0-{length - 1}",
        )
        with closing(result["Body"]) as body:
            total = int(result["ContentRange"].rpartition("/")[2])
            return body.read(length), total, result["ETag"]
    except ClientError as exc:
        if exc.response["Error"]["Code"] in {"404", "NoSuchKey", "NotFound", "InvalidRange"}:
            raise HTTPException(404, "The video did not finish uploading. Try again.") from exc
        raise HTTPException(503, "Could not check the video. Try again.") from exc
    except (BotoCoreError, OSError) as exc:
        raise HTTPException(503, "Could not check the video. Try again.") from exc


def publish_clip(media_id: UUID, etag: str, storage_bucket: str) -> None:
    """Keep exactly the bytes that were checked. The upload link cannot reach this copy."""
    client, staging = _storage(storage_bucket), _staging_key(media_id)
    try:
        client.copy_object(
            Bucket=storage_bucket,
            Key=object_key(media_id, "clip"),
            CopySource={"Bucket": storage_bucket, "Key": staging},
            CopySourceIfMatch=etag,
        )
        client.delete_object(Bucket=storage_bucket, Key=staging)
    except (BotoCoreError, ClientError, OSError) as exc:
        raise HTTPException(503, "Could not save this video. Try again.") from exc


def store(media_id: UUID, content: bytes, storage_bucket: str) -> None:
    client = _storage(storage_bucket)
    try:
        client.put_object(
            Bucket=storage_bucket,
            Key=object_key(media_id),
            Body=content,
            ContentType="image/jpeg",
            CacheControl="private, no-store",
        )
    except (BotoCoreError, ClientError, OSError) as exc:
        # A request can time out after R2 accepts it. Remove this upload's unique key.
        try:
            delete(media_id, storage_bucket)
        except HTTPException:
            logger.warning("Could not clean up failed Encore photo upload %s", media_id)
        raise HTTPException(503, "Could not save the Encore photo. Try again.") from exc


def read(media_id: UUID, size: int, storage_bucket: str) -> bytes:
    try:
        result = _storage(storage_bucket).get_object(
            Bucket=storage_bucket, Key=object_key(media_id)
        )
        body = result["Body"]
        try:
            if result["ContentLength"] != size:
                raise HTTPException(503, "Encore photo size does not match its saved record")
            content = body.read(size + 1)
        finally:
            body.close()
        if len(content) != size:
            raise HTTPException(503, "Could not read the complete Encore photo")
        return content
    except ClientError as exc:
        if exc.response["Error"]["Code"] in {"404", "NoSuchKey", "NotFound"}:
            raise HTTPException(404, "Media is no longer available") from exc
        raise HTTPException(503, "Could not load the Encore photo. Try again.") from exc
    except (BotoCoreError, OSError) as exc:
        raise HTTPException(503, "Could not load the Encore photo. Try again.") from exc


def delete(media_id: UUID, storage_bucket: str, kind: str = "recap_photo") -> None:
    keys = [object_key(media_id, kind)]
    if kind == "clip":
        keys.append(_staging_key(media_id))
    try:
        for key in keys:
            _storage(storage_bucket).delete_object(Bucket=storage_bucket, Key=key)
    except (BotoCoreError, ClientError, OSError) as exc:
        raise HTTPException(503, "Could not remove this upload. Try again.") from exc
