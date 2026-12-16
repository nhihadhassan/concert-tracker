"""Issue a Clerk application invitation linked to one reviewed Encore member."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from uuid import UUID

import httpx
import psycopg

from backend.settings import get_settings
from sync.config import atomic_write_text


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--member", type=UUID, required=True)
    delivery = parser.add_mutually_exclusive_group(required=True)
    delivery.add_argument("--send", action="store_true", help="Send to the member's recorded email")
    delivery.add_argument(
        "--private-link", type=Path, help="Write the link to a private local file"
    )
    args = parser.parse_args()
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
        row = connection.execute(
            """
            select m.email::text from public.app_members m
            join public.library_memberships l on l.member_id = m.user_id
            where m.user_id = %s and m.is_active and m.deleted_at is null
              and not exists (select 1 from public.auth_identities i where i.member_id = m.user_id)
            limit 1 for update of m
            """,
            (args.member,),
        ).fetchone()
        if not row:
            raise SystemExit("This member needs an active library and no existing sign-in")
        issued = connection.execute(
            """
            insert into public.auth_enrollments (member_id, expires_at)
            values (%s, now() + interval '2 days') returning id
            """,
            (args.member,),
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
