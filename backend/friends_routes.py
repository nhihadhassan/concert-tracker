"""Explicit, revocable concert sharing between accepted friends."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal, Optional
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.account_data import AccountData
from backend.identity import PublicUser, current_user
from backend.library_routes import _find_concert, _review_result
from backend.settings import commercial_enabled, get_settings
from backend.supabase_rest import get_rest_client

router = APIRouter(prefix="/v1/friends", tags=["friends"])
Status = Literal["request", "accept", "remove", "mute", "unmute", "block", "unblock"]
Kind = Literal["going", "review"]

# Own posts stay available for management. Feed-only mute is applied separately.
_CAN_SEE = """
    (
        p.author_id = %(member)s
        or (
            exists (
                select 1 from public.friendships f
                where f.first_member = least(p.author_id, %(member)s::uuid)
                  and f.second_member = greatest(p.author_id, %(member)s::uuid)
                  and f.accepted_at is not null
            )
            and not exists (
                select 1 from public.friend_controls b
                where b.blocked and (
                    (b.member_id = %(member)s and b.other_member = p.author_id)
                    or (b.member_id = p.author_id and b.other_member = %(member)s)
                )
            )
        )
    )
"""
_POSTS_IN_VIEW = f"""
    from public.friend_posts p
    join public.social_events e on e.id = p.event_id
    join public.social_profiles s on s.member_id = p.author_id
    join public.app_members m on m.user_id = p.author_id
    join public.concerts c on c.id = p.concert_id and c.deleted_at is null
    join public.concert_attendees a on a.concert_id = c.id and a.user_id = p.author_id
        and a.deleted_at is null
    where p.withdrawn_at is null and m.is_active and m.deleted_at is null
      and coalesce(to_jsonb(p)->>'audience', 'friends') = 'friends'
      and {_CAN_SEE}
      and (
        (p.kind = 'going' and a.attendance_status = 'Planned' and c.status != 'Cancelled'
         and c.concert_date = e.local_date and c.artist = e.artist and c.venue = e.venue
         and e.local_date >= (now() at time zone e.venue_zone)::date)
        or (
            p.kind = 'review' and a.attendance_status = 'Attended'
            and (p.review_id is null or exists (
                select 1 from public.concert_reviews r where r.id = p.review_id
                    and r.reviewer_user_id = p.author_id and r.deleted_at is null
            ))
        )
      )
"""
_NOT_REMOVED = """
      and not exists (
          select 1 from public.encore_moderation_decisions d
          where d.subject_kind = 'activity' and d.subject_id = p.id and d.decision = 'remove'
      )
"""


def _available_posts() -> str:
    # Moderation arrives with the commercial schema.
    return _POSTS_IN_VIEW + (_NOT_REMOVED if commercial_enabled() else "")


def limit_social(request: Request) -> None:
    """Slow down bulk requests and reports where accounts share one deployment."""
    if commercial_enabled():
        # Imported here: that module depends on this one.
        from backend.encore_request_limits import reserve_request

        reserve_request(request, "social")


_POST_FIELDS = """
    select p.id, p.event_id, p.kind, p.published_at, p.score, p.review_text,
           s.handle, m.display_name, e.artist, e.venue, e.local_date,
           p.author_id = %(member)s as is_mine
"""


class ProfileWrite(BaseModel):
    handle: str = Field(pattern=r"^[a-z0-9_]{3,24}$")


class PublishWrite(BaseModel):
    kind: Kind
    audience: Literal["friends", "followers"] = "friends"
    share_rating: bool = False
    review_text: str = Field(default="", max_length=1000)
    venue_zone: Optional[str] = Field(default=None, max_length=80)


class FriendPost(BaseModel):
    id: UUID
    event_id: UUID
    kind: Kind
    published_at: datetime
    score: Optional[float]
    review_text: Optional[str]
    handle: str
    display_name: str
    artist: str
    venue: str
    local_date: date
    is_mine: bool


class FeedResponse(BaseModel):
    upcoming: list[FriendPost]
    reviews: list[FriendPost]
    next_review: Optional[UUID] = None


class ReportWrite(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


def account(rest: Any = Depends(get_rest_client, scope="function")) -> AccountData:
    if not isinstance(rest, AccountData) or not get_settings().friends_enabled:
        raise HTTPException(404, "Friends is available with an Encore account")
    return rest


def _profile(connection, member):
    return connection.execute(
        "select handle from public.social_profiles where member_id = %s", (member,)
    ).fetchone()


def _needs_profile(connection, member):
    if not _profile(connection, member):
        raise HTTPException(409, "Set a Friends handle first")


@router.get("/profile")
def profile(user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)):
    with rest._connection() as connection:
        row = _profile(connection, user.user_id)
    return {"handle": row["handle"] if row else None}


@router.put("/profile")
def set_profile(
    payload: ProfileWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        written = connection.execute(
            """
            insert into public.social_profiles (member_id, handle) values (%s, %s)
            on conflict do nothing returning handle
            """,
            (user.user_id, payload.handle),
        ).fetchone()
        if not written:
            current = _profile(connection, user.user_id)
            if not current or current["handle"] != payload.handle:
                raise HTTPException(409, "This handle is unavailable or you already have one")
    return {"handle": payload.handle}


@router.get("/connections")
def connections(user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)):
    with rest._connection() as connection:
        return connection.execute(
            """
            with related as (
                select case when first_member = %(member)s then second_member
                            else first_member end as other,
                       case when accepted_at is not null then 'accepted'
                            when requester = %(member)s then 'requested'
                            else 'received' end as relationship
                from public.friendships where %(member)s in (first_member, second_member)
                union all
                select other_member, 'blocked' from public.friend_controls
                where member_id = %(member)s and blocked
            )
            select s.handle,
                   -- A name stays private until both sides have agreed to connect.
                   case when r.relationship in ('accepted', 'received') then m.display_name
                        else s.handle end as display_name,
                   r.relationship, coalesce(c.muted, false) as muted
            from related r
            join public.social_profiles s on s.member_id = r.other
            join public.app_members m on m.user_id = r.other
                and m.is_active and m.deleted_at is null
            left join public.friend_controls c on c.member_id = %(member)s
                and c.other_member = r.other
            order by display_name, s.handle
            """,
            {"member": user.user_id},
        ).fetchall()


@router.post("/connections/{handle}/{action}", dependencies=[Depends(limit_social)])
def update_connection(
    handle: str,
    action: Status,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        _needs_profile(connection, user.user_id)
        other = connection.execute(
            """
            select s.member_id from public.social_profiles s
            join public.app_members m on m.user_id = s.member_id
            where s.handle = %s and m.is_active and m.deleted_at is null
            """,
            (handle.lower(),),
        ).fetchone()
        if not other or other["member_id"] == user.user_id:
            raise HTTPException(404, "Handle not found")
        other_id = other["member_id"]
        pair = tuple(sorted((user.user_id, other_id)))
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"friends:{pair[0]}:{pair[1]}",),
        )
        if action in {"request", "accept"}:
            blocked = connection.execute(
                """
                select 1 from public.friend_controls where blocked and (
                    (member_id = %s and other_member = %s) or
                    (member_id = %s and other_member = %s)
                ) limit 1
                """,
                (*pair, *reversed(pair)),
            ).fetchone()
            if blocked:
                raise HTTPException(404, "This connection is unavailable")
        if action == "request":
            connection.execute(
                "insert into public.friendships values (%s, %s, %s, null) on conflict do nothing",
                (*pair, user.user_id),
            )
        elif action == "accept":
            accepted = connection.execute(
                """
                update public.friendships set accepted_at = coalesce(accepted_at, now())
                where first_member = %s and second_member = %s and requester != %s
                returning first_member
                """,
                (*pair, user.user_id),
            ).fetchone()
            if not accepted:
                raise HTTPException(404, "Friend request not found")
        elif action in {"block", "unblock", "mute", "unmute"}:
            column = "blocked" if action in {"block", "unblock"} else "muted"
            connection.execute(
                f"""
                insert into public.friend_controls (member_id, other_member, {column})
                values (%s, %s, %s) on conflict (member_id, other_member)
                do update set {column} = excluded.{column}
                """,
                (user.user_id, other_id, action in {"block", "mute"}),
            )
        if action in {"block", "remove"}:
            connection.execute(
                "delete from public.friendships where first_member = %s and second_member = %s",
                pair,
            )
        if action == "block" and commercial_enabled():
            connection.execute(
                """
                delete from public.encore_follows where (follower_id = %s and author_id = %s)
                    or (follower_id = %s and author_id = %s)
                """,
                (*pair, *reversed(pair)),
            )
    return {"ok": True}


@router.get("/feed", response_model=FeedResponse)
def feed(
    after: Optional[UUID] = Query(default=None),
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    bindings = {"member": user.user_id, "after": after}
    visible_feed = (
        _available_posts()
        + """
        and not exists (
            select 1 from public.friend_controls fc
            where fc.member_id = %(member)s and fc.other_member = p.author_id and fc.muted
        )
    """
    )
    with rest._connection() as connection:
        upcoming = connection.execute(
            _POST_FIELDS
            + visible_feed
            + " and p.kind = 'going' order by e.local_date, p.published_at, p.id limit 100",
            bindings,
        ).fetchall()
        after_order = ""
        if after is not None:
            cursor = connection.execute(
                "select p.published_at, p.id "
                + visible_feed
                + " and p.id = %(after)s and p.kind = 'review'",
                bindings,
            ).fetchone()
            if cursor is None:
                raise HTTPException(409, "Refresh your recent reviews")
            bindings.update({"cursor_date": cursor["published_at"], "cursor_id": cursor["id"]})
            after_order = " and (p.published_at, p.id) < (%(cursor_date)s, %(cursor_id)s)"
        reviews = connection.execute(
            _POST_FIELDS
            + visible_feed
            + " and p.kind = 'review'"
            + after_order
            + " order by p.published_at desc, p.id desc limit 26",
            bindings,
        ).fetchall()
    return FeedResponse(
        upcoming=upcoming,
        reviews=reviews[:25],
        next_review=reviews[24]["id"] if len(reviews) > 25 else None,
    )


@router.get("/shows/{event_id}", response_model=list[FriendPost])
def show(
    event_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    rows = _show_posts(rest, user.user_id, event_id)
    if not rows:
        raise HTTPException(404, "This show is no longer shared with you")
    return rows


def _show_posts(rest, member, event):
    with rest._connection() as connection:
        return connection.execute(
            _POST_FIELDS
            + _available_posts()
            + " and e.id = %(event)s order by p.published_at desc, p.id desc limit 100",
            {"member": member, "event": event},
        ).fetchall()


@router.post("/shows/{event_id}/save")
def save_show(
    event_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    rows = _show_posts(rest, user.user_id, event_id)
    if not rows:
        raise HTTPException(404, "This show is no longer shared with you")
    with rest._connection() as connection:
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"save:{user.library_id}:{event_id}",),
        )
        existing = connection.execute(
            """
            select m.concert_id from public.social_event_concerts s
            join public.library_concerts m on m.concert_id = s.concert_id
            join public.concerts c on c.id = s.concert_id and c.deleted_at is null
            where s.event_id = %s and m.library_id = %s order by c.created_at, c.id limit 1
            """,
            (event_id, user.library_id),
        ).fetchone()
        if existing:
            return existing
        item = rows[0]
        concert_id = uuid4()
        rest.insert(
            "concerts",
            {
                "id": str(concert_id),
                "artist": item["artist"],
                "venue": item["venue"],
                "concert_date": item["local_date"].isoformat(),
                "status": "Want to Go",
            },
        )
        connection.execute(
            "insert into public.social_event_concerts values (%s, %s)", (concert_id, event_id)
        )
    return {"concert_id": concert_id}


@router.get("/concerts/{concert_id}/posts")
def post_state(
    concert_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    if not _find_concert(rest, concert_id):
        raise HTTPException(404, "Concert not found")
    with rest._connection() as connection:
        return connection.execute(
            """
            select id, event_id, kind, score, review_text,
                   coalesce(to_jsonb(friend_posts)->>'audience', 'friends') as audience
            from public.friend_posts
            where author_id = %s and concert_id = %s and withdrawn_at is null order by kind
            """,
            (user.user_id, concert_id),
        ).fetchall()


@router.post("/concerts/{concert_id}/posts")
def publish(
    concert_id: UUID,
    payload: PublishWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        if payload.audience == "followers" and not commercial_enabled():
            raise HTTPException(404, "Followers sharing is unavailable")
        _needs_profile(connection, user.user_id)
        # Serialize sharing/withdrawal for this concert during the transaction.
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))", (str(concert_id),)
        )
        concert = _find_concert(rest, concert_id)
        if not concert:
            raise HTTPException(404, "Concert not found")
        attendance = rest.select(
            "concert_attendees",
            params={
                "concert_id": f"eq.{concert_id}",
                "user_id": f"eq.{user.user_id}",
                "deleted_at": "is.null",
                "limit": 1,
            },
        )
        needed = "Planned" if payload.kind == "going" else "Attended"
        if not attendance or attendance[0]["attendance_status"] != needed:
            raise HTTPException(422, "Confirm your attendance in the journal first")
        review_text, score, review_id = None, None, None
        current_event = connection.execute(
            """
            select e.* from public.social_events e
            join public.social_event_concerts l on l.event_id = e.id
            where l.concert_id = %s
            """,
            (concert_id,),
        ).fetchone()
        zone = payload.venue_zone or (
            current_event["venue_zone"] if current_event else "America/Toronto"
        )
        try:
            venue_now = datetime.now(ZoneInfo(zone)).date()
        except (ValueError, ZoneInfoNotFoundError) as exc:
            raise HTTPException(422, "Enter a valid venue time zone") from exc
        concert_date = date.fromisoformat(concert["concert_date"])
        if payload.kind == "going" and (
            concert["status"] == "Cancelled" or concert_date < venue_now
        ):
            raise HTTPException(422, "Only upcoming shows can be shared as Going")
        if payload.kind == "review":
            if concert["status"] == "Cancelled" or concert_date > venue_now:
                raise HTTPException(422, "Reviews can be shared after the show")
            review_text = payload.review_text.strip() or None
            existing_review = rest.select(
                "concert_reviews",
                params={
                    "concert_id": f"eq.{concert_id}",
                    "reviewer_user_id": f"eq.{user.user_id}",
                    "deleted_at": "is.null",
                    "limit": 1,
                },
            )
            review_id = existing_review[0]["id"] if existing_review else None
            if payload.share_rating:
                final = _review_result(existing_review[0]).final_rating if existing_review else None
                if final is None:
                    raise HTTPException(422, "Save your rating before sharing it")
                score = final
            if score is None and review_text is None:
                raise HTTPException(422, "Include a rating or review")

        if current_event and (
            current_event["artist"],
            current_event["venue"],
            current_event["local_date"],
            current_event["venue_zone"],
        ) == (concert["artist"], concert["venue"], concert_date, zone):
            event_id = current_event["id"]
        else:
            event_id = connection.execute(
                """
                insert into public.social_events (artist, venue, local_date, venue_zone)
                values (%s, %s, %s, %s) returning id
                """,
                (concert["artist"], concert["venue"], concert_date, zone),
            ).fetchone()["id"]
            connection.execute(
                """
                insert into public.social_event_concerts values (%s, %s)
                on conflict (concert_id) do update set event_id = excluded.event_id
                """,
                (concert_id, event_id),
            )
        if commercial_enabled():
            removed = connection.execute(
                """
                select 1 from public.friend_posts p
                where p.author_id = %s and p.concert_id = %s and p.kind = %s
                """
                + _NOT_REMOVED.replace("and not exists", "and exists"),
                (user.user_id, concert_id, payload.kind),
            ).fetchone()
            if removed:
                raise HTTPException(403, "A moderator removed this post")
        post = connection.execute(
            """
            insert into public.friend_posts
                (author_id, concert_id, event_id, kind, score, review_text, review_id)
            values (%s, %s, %s, %s, %s, %s, %s)
            on conflict (author_id, concert_id, kind) do update set event_id = excluded.event_id,
                score = excluded.score, review_text = excluded.review_text,
                review_id = excluded.review_id,
                published_at = case when friend_posts.withdrawn_at is not null
                    then now() else friend_posts.published_at end, withdrawn_at = null
            returning id, event_id
            """,
            (user.user_id, concert_id, event_id, payload.kind, score, review_text, review_id),
        ).fetchone()
        if commercial_enabled():
            connection.execute(
                "update public.friend_posts set audience = %s where id = %s",
                (payload.audience, post["id"]),
            )
        return post


@router.delete("/posts/{post_id}")
def withdraw(
    post_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    with rest._connection() as connection:
        updated = connection.execute(
            """
            update public.friend_posts set withdrawn_at = coalesce(withdrawn_at, now())
            where id = %s and author_id = %s returning id
            """,
            (post_id, user.user_id),
        ).fetchone()
    if not updated:
        raise HTTPException(404, "Post not found")
    return {"ok": True}


@router.post("/posts/{post_id}/report", dependencies=[Depends(limit_social)])
def report(
    post_id: UUID,
    payload: ReportWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        visible = connection.execute(
            "select p.id " + _available_posts() + " and p.id = %(post)s",
            {"member": user.user_id, "post": post_id},
        ).fetchone()
        if not visible:
            raise HTTPException(404, "Post not found")
        if not payload.reason.strip():
            raise HTTPException(422, "Enter a reason")
        connection.execute(
            """
            insert into public.friend_reports (reporter_id, post_id, reason)
            values (%s, %s, %s) on conflict do nothing
            """,
            (user.user_id, post_id, payload.reason.strip()),
        )
    return {"ok": True}
