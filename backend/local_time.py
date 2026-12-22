"""The calendar day where Encore's members are.

Vercel runs in UTC, so after early evening in Toronto `date.today()` is already tomorrow.
"""

from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

LOCAL_ZONE = ZoneInfo("America/Toronto")


def local_today(now: datetime | None = None) -> date:
    return (now or datetime.now(LOCAL_ZONE)).astimezone(LOCAL_ZONE).date()
