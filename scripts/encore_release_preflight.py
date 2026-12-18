#!/usr/bin/env python3
"""Check Encore release configuration without contacting providers or printing values."""

from __future__ import annotations

import argparse
import os
import re
import sys
from urllib.parse import urlsplit
from uuid import UUID

PROFILE_BUCKET = {
    "local-fixture": "encore-photos",
    "hosted-friends": "encore-friends-preview-photos",
    "commercial-scaffold": "encore-commercial-photos",
}
R2_KEYS = ("ENCORE_R2_ACCOUNT_ID", "ENCORE_R2_ACCESS_KEY_ID", "ENCORE_R2_SECRET_ACCESS_KEY")


def https_origin(value: str) -> bool:
    try:
        url = urlsplit(value)
        return bool(
            url.scheme == "https"
            and url.hostname
            and url.hostname not in {"localhost", "127.0.0.1", "::1"}
            and "*" not in url.hostname
            and url.port in {None, 443}
            and url.username is None
            and url.password is None
            and url.path in {"", "/"}
            and not url.query
            and not url.fragment
        )
    except ValueError:
        return False


def uuid_value(value: str) -> bool:
    try:
        return UUID(value).int != 0
    except ValueError:
        return False


def postgres_url(value: str) -> bool:
    try:
        url = urlsplit(value)
        return url.scheme in {"postgres", "postgresql"} and bool(url.hostname and url.path[1:])
    except ValueError:
        return False


def inspect(profile: str, env: dict[str, str]) -> list[tuple[str, str]]:
    checks: list[tuple[str, str]] = []

    def check(name: str, ok: bool, detail: str) -> None:
        checks.append(("PASS" if ok else "FAIL", f"{name}: {detail}"))

    def setting(name: str) -> str:
        return env.get(name, "").strip()

    def enabled(name: str) -> bool:
        return setting(name).lower() == "true"

    commercial = enabled("ENCORE_COMMERCIAL_ENABLED")
    friends = enabled("ENCORE_FRIENDS_ENABLED")
    chat = enabled("ENCORE_GROUP_CHAT_ENABLED")
    seat_views = enabled("ENCORE_SEAT_VIEWS_ENABLED")
    clips = enabled("ENCORE_HOUSEHOLD_CLIPS_ENABLED")
    account_id, access_key, secret = (setting(name) for name in R2_KEYS)
    has_r2 = bool(account_id or access_key or secret)
    complete_r2 = bool(re.fullmatch(r"[a-f0-9]{32}", account_id) and access_key and secret)
    bucket = setting("ENCORE_R2_BUCKET")
    check("R2 configuration", not has_r2 or complete_r2, "provide all three server-only values")
    check(
        "R2 bucket",
        (not bucket and (profile == "local-fixture" or not has_r2))
        or (complete_r2 and bucket == PROFILE_BUCKET[profile]),
        f"dedicated bucket for this profile is {PROFILE_BUCKET[profile]}",
    )
    moderators = [value.strip() for value in setting("ENCORE_MODERATOR_IDS").split(",")]
    check("moderator IDs", all(uuid_value(v) for v in moderators if v), "use Encore member UUIDs")
    check(
        "commercial dependencies",
        (not commercial or friends) and (not chat or commercial),
        "commercial preview requires Friends and named chats require the commercial preview",
    )
    check(
        "profile flags",
        not (seat_views or clips)
        or (commercial and uuid_value(setting("ENCORE_HOUSEHOLD_LIBRARY_ID"))),
        "household experiments require the preview and an explicit library UUID",
    )
    if profile == "hosted-friends":
        check(
            "Clerk auth",
            setting("ENCORE_AUTH_MODE").lower() == "clerk"
            and https_origin(setting("CLERK_ISSUER"))
            and bool(setting("CLERK_SECRET_KEY"))
            and setting("VITE_CLERK_PUBLISHABLE_KEY").startswith(("pk_test_", "pk_live_")),
            "Clerk mode, HTTPS issuer, backend secret and frontend publishable key required",
        )
        check(
            "Clerk origin", https_origin(setting("CLERK_APP_ORIGIN")), "set the exact HTTPS origin"
        )
        check(
            "database",
            setting("DATA_PROVIDER").lower() == "neon" and postgres_url(setting("DATABASE_URL")),
            "use the isolated Neon database connection",
        )
        check("media credentials", not commercial or complete_r2, "hosted photo recaps need R2")
        check(
            "hosted household clips", not clips, "household clips currently require local storage"
        )
    elif profile == "commercial-scaffold":
        check(
            "public release flags",
            not any(
                enabled(f"ENCORE_{feature}_ENABLED")
                for feature in (
                    "PUBLIC_PROFILES",
                    "BILLING",
                    "TICKET_REFERRALS",
                )
            ),
            "public profiles, billing and ticket referrals stay disabled during rehearsal",
        )
    return checks


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=PROFILE_BUCKET)
    args = parser.parse_args()
    results = inspect(args.profile, dict(os.environ))
    print(f"Encore release preflight ({args.profile})")
    for status, message in results:
        print(f"{status} {message}")
    print(
        "MANUAL Verify provider access, deployment protection, bucket scope, and database identity."
    )
    return 1 if any(status == "FAIL" for status, _ in results) else 0


if __name__ == "__main__":
    sys.exit(main())
