"""Issue a Clerk application invitation linked to one reviewed Encore member."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import psycopg

from backend.settings import get_settings
from sync.config import atomic_write_text


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--member", type=UUID, help="Invite an existing reviewed member")
    target.add_argument("--friend-email", help="Invite this address to a new private library")
    parser.add_argument("--display-name", help="Required with --friend-email")
    delivery = parser.add_mutually_exclusive_group(required=True)
    delivery.add_argument("--send", action="store_true", help="Send to the member's recorded email")
    delivery.add_argument(
        "--private-link", type=Path, help="Write the link to a private local file"
    )
    args = parser.parse_args()
    if (args.friend_email is None) != (args.display_name is None):
        parser.error("--friend-email and --display-name must be supplied together")
    if args.friend_email is not None:
        email = args.friend_email.strip()
        display_name = args.display_name.strip()
        if len(email) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            parser.error("--friend-email must be a valid email address")
        if not 1 <= len(display_name) <= 80:
            parser.error("--display-name must contain 1 to 80 characters")
    settings = get_settings()
    if (
        settings.auth_mode != "clerk"
        or settings.data_provider != "neon"
        or not settings.database_url
        or not settings.clerk_issuer
        or not settings.clerk_secret_key
        or not settings.clerk_app_origin
    ):
        parser.error("Use an isolated, configured Encore accounts environment")

    with psycopg.connect(settings.database_url, connect_timeout=5) as connection:
        member_id = args.member
        if args.friend_email is not None:
            member_id, library_id = uuid4(), uuid4()
            inserted = connection.execute(
                """
                insert into public.app_members (user_id, email, display_name)
                values (%s, %s, %s) on conflict (email) do nothing returning user_id
                """,
                (member_id, email, display_name),
            ).fetchone()
            if not inserted:
                raise SystemExit("An account already uses that email; no invitation was created")
            connection.execute(
                "insert into public.libraries (id, name) values (%s, %s)",
                (library_id, f"{display_name}'s library"),
            )
            connection.execute(
                """
                insert into public.library_memberships (library_id, member_id, role)
                values (%s, %s, 'owner')
                """,
                (library_id, member_id),
            )
        row = connection.execute(
            """
            select m.email::text from public.app_members m
            join public.library_memberships l on l.member_id = m.user_id
            where m.user_id = %s and m.is_active and m.deleted_at is null
              and not exists (select 1 from public.auth_identities i where i.member_id = m.user_id)
            limit 1 for update of m
            """,
            (member_id,),
        ).fetchone()
        if not row:
            raise SystemExit("This member needs an active library and no existing sign-in")
        issued = connection.execute(
            """
            insert into public.auth_enrollments (member_id, expires_at)
            values (%s, now() + interval '2 days') returning id
            """,
            (member_id,),
        ).fetchone()
        try:
            response = httpx.post(
                "https://api.clerk.com/v1/invitations",
                headers={"Authorization": f"Bearer {settings.clerk_secret_key}"},
                json={
                    "email_address": row[0],
                    "expires_in_days": 2,
                    "notify": args.send,
                    "redirect_url": f"{settings.clerk_app_origin}/?join={issued[0]}",
                    "public_metadata": {"encore_enrollment": str(issued[0])},
                },
                timeout=12,
            )
            response.raise_for_status()
            invitation = response.json()
        except (httpx.HTTPError, ValueError):
            raise SystemExit("Clerk did not confirm the invitation") from None
        if args.private_link:
            link = invitation.get("url")
            if not isinstance(link, str) or not link.startswith("https://"):
                raise SystemExit("Clerk did not return a private invitation link")
            atomic_write_text(args.private_link, json.dumps({"url": link}) + "\n")
    print("Clerk invitation issued")


if __name__ == "__main__":
    main()
