"""Shows an inviter went to with a new member, offered to them when they sign up.

The inviter picks the shows while making the link. Only the public facts of those shows are
offered: never price, seat, notes, ratings or who else was there.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import re
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import commercial_account
from backend.library_models import ConcertCreate
from backend.library_routes import create_concert

router = APIRouter(prefix="/v1/encore/shared-shows", tags=["encore-invites"])

# A library's shows that this member went to.
_CATALOG_IMAGE = re.compile(r"^https://([a-z0-9-]+\.)*(mzstatic\.com|ticketm\.net|scdn\.co)/")


def public_image(value: Any) -> Any:
    """Any other link could be private, or could tell its owner who is looking."""
    return value if value and _CATALOG_IMAGE.match(value) else None


ATTENDED = """
    select c.id, c.artist, c.tour_name, c.concert_date, c.venue, c.genre, c.concert_type,
           c.setlist_url, c.spotify_url, c.image_url, c.companions
    from public.concerts c
    join public.library_concerts l on l.concert_id = c.id and l.library_id = %(library)s
    where c.deleted_at is null and c.status = 'Attended' and not exists (
        select 1 from public.concert_attendees a
        where a.concert_id = c.id and a.user_id = %(member)s and a.deleted_at is null
          and a.attendance_status = 'Did Not Attend'
    )
"""


def inviter_shows(connection, library_id: str, member_id: UUID) -> list[dict[str, Any]]:
    """Every show the inviter went to, with who they recorded as being there."""
    values = {"library": library_id, "member": member_id}
    rows = connection.execute(ATTENDED + " order by c.concert_date desc, c.id", values).fetchall()
    attendees = connection.execute(
        """
        select a.concert_id, m.display_name
        from public.concert_attendees a
        join public.library_concerts l on l.concert_id = a.concert_id and l.library_id = %(library)s
        join public.app_members m on m.user_id = a.user_id
        where a.user_id <> %(member)s and a.deleted_at is null and a.attendance_status = 'Attended'
        """,
        values,
    ).fetchall()
    present: dict[UUID, list[str]] = {}
    for row in attendees:
        present.setdefault(row["concert_id"], []).append(row["display_name"])
    return [
        {
            "id": str(row["id"]),
            "artist": row["artist"],
            "date": str(row["concert_date"]),
            "venue": row["venue"],
            "with": [
                guest.strip()
                for guest in (row["companions"] or "").split(",") + present.get(row["id"], [])
                if guest.strip()
            ],
        }
        for row in rows
    ]


def _offered(connection, rest: AccountData) -> tuple[str, list[dict[str, Any]]]:
    """The inviter's name and the picked shows this member does not have yet."""
    link = connection.execute(
        """
        select l.concert_ids, l.created_by, m.display_name, s.library_id
        from public.encore_invite_links l
        join public.app_members m on m.user_id = l.created_by
        join public.library_memberships s on s.member_id = l.created_by
        where l.member_id = %s and m.is_active and m.deleted_at is null
        """,
        (rest.member.user_id,),
    ).fetchone()
    if not link or not link["concert_ids"]:
        return "", []
    rows = connection.execute(
        ATTENDED + " and c.id = any(%(picked)s) order by c.concert_date desc, c.id",
        {
            "library": link["library_id"],
            "member": link["created_by"],
            "picked": link["concert_ids"],
        },
    ).fetchall()
    mine = {
        (row["artist"].casefold(), row["concert_date"])
        for row in connection.execute(
            """
            select c.artist, c.concert_date from public.concerts c
            join public.library_concerts l on l.concert_id = c.id and l.library_id = %s
            where c.deleted_at is null
            """,
            (rest.library_id,),
        ).fetchall()
    }
    return link["display_name"], [
        row for row in rows if (row["artist"].casefold(), row["concert_date"]) not in mine
    ]


def _web_address(value: Optional[str]) -> Optional[str]:
    """Only public links travel between accounts; uploads stay with their owner."""
    return value if value and value.startswith("https://") else None


@router.get("")
def shared_shows(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        inviter, rows = _offered(connection, rest)
    return {
        "from": inviter,
        "shows": [
            {
                "id": str(row["id"]),
                "artist": row["artist"],
                "date": str(row["concert_date"]),
                "venue": row["venue"],
                "image": _web_address(row["image_url"]),
            }
            for row in rows
        ],
    }


class SharedAttendance(StrictAlbumInput):
    ids: list[UUID] = Field(min_length=1, max_length=100)


@router.post("")
def add_shared_shows(payload: SharedAttendance, rest: AccountData = Depends(commercial_account)):
    """Copy the chosen suggestions into this member's library as attended."""
    with rest._connection() as connection:
        # Two taps must not make two entries.
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"shared-shows:{rest.library_id}",),
        )
        inviter, rows = _offered(connection, rest)
        chosen = [row for row in rows if row["id"] in set(payload.ids)]
        if not chosen:
            raise HTTPException(404, "Those shows are no longer available")
        for row in chosen:
            create_concert(
                ConcertCreate(
                    id=uuid4(),
                    artist=row["artist"],
                    tour=row["tour_name"],
                    date=row["concert_date"],
                    venue=row["venue"],
                    genre=row["genre"],
                    type=row["concert_type"],
                    setlist_url=_web_address(row["setlist_url"]),
                    spotify_url=_web_address(row["spotify_url"]),
                    image=_web_address(row["image_url"]),
                    companions=inviter,
                    status="Attended",
                ),
                idempotency_key=uuid4(),
                user=rest.member,
                rest=rest,
            )
    return {"added": len(chosen)}
