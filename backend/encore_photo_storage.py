"""Private R2 storage for sanitized Encore photos."""

import logging
import os
import re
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


def object_key(media_id: UUID) -> str:
    return f"photos/{media_id.hex}.jpg"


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


def delete(media_id: UUID, storage_bucket: str) -> None:
    try:
        _storage(storage_bucket).delete_object(Bucket=storage_bucket, Key=object_key(media_id))
    except (BotoCoreError, ClientError, OSError) as exc:
        raise HTTPException(503, "Could not remove the Encore photo. Try again.") from exc
