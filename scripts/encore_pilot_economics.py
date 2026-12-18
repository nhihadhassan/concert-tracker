#!/usr/bin/env python3
"""Calculate offline Encore pilot unit economics from local aggregate JSON.

Input schema (all monetary values are CAD, monthly totals):
{
  "monthly_supporters": 3, "annual_supporters": 2,
  "referral_commissions_cad": "12.50", "active_members": 20,
  "expenses_cad": {"payment_fees": "4", "provider": "8",
    "hosting": "10", "support": "20", "other": "0"},
  "media": {"photo_uploads": 10, "photo_views": 50,
    "photo_delivery_cad": "2", "clip_uploads": 1,
    "clip_views": 4, "clip_delivery_cad": "3"}
}

Monthly supporters recognize CAD 5 each; annual supporters recognize CAD 40 / 12
each. Expense categories are undiscounted monthly totals and are summed once.
Media delivery is included in expenses only when entered there; media fields
provide separate per-upload/per-view rates and are not added again. No network,
payment service, billing integration, or personal-level data is used.
"""

from __future__ import annotations

import argparse
import json
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

ZERO = Decimal("0")


def decimal_value(value: Any, field: str) -> Decimal:
    if isinstance(value, bool):
        raise ValueError(f"{field} must be a non-negative number")
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError(f"{field} must be a non-negative number") from None
    if not result.is_finite() or result < ZERO:
        raise ValueError(f"{field} must be a non-negative number")
    return result


def count_value(value: Any, field: str) -> int:
    number = decimal_value(value, field)
    if number != number.to_integral_value():
        raise ValueError(f"{field} must be a whole number")
    return int(number)


def calculate(data: dict[str, Any]) -> dict[str, Any]:
    monthly = count_value(data.get("monthly_supporters", 0), "monthly_supporters")
    annual = count_value(data.get("annual_supporters", 0), "annual_supporters")
    members = count_value(data.get("active_members", 0), "active_members")
    referrals = decimal_value(data.get("referral_commissions_cad", 0), "referral_commissions_cad")
    expense_map = data.get("expenses_cad", {})
    media = data.get("media", {})
    if not isinstance(expense_map, dict) or not isinstance(media, dict):
        raise ValueError("expenses_cad and media must be JSON objects")
    expenses = {str(k): decimal_value(v, f"expenses_cad.{k}") for k, v in expense_map.items()}
    expense_total = sum(expenses.values(), ZERO)
    supporter_revenue = Decimal(monthly) * Decimal("5") + Decimal(annual) * Decimal("40") / Decimal(
        "12"
    )
    revenue = supporter_revenue + referrals
    result: dict[str, Any] = {
        "currency": "CAD",
        "supporter_revenue_monthly_cad": str(supporter_revenue),
        "referral_commissions_monthly_cad": str(referrals),
        "total_monthly_revenue_cad": str(revenue),
        "monthly_expenses_cad": {key: str(value) for key, value in expenses.items()},
        "total_monthly_expenses_cad": str(expense_total),
        "net_monthly_contribution_cad": str(revenue - expense_total),
        "active_members": members,
        "cost_per_active_member_cad": str(expense_total / members) if members else None,
    }
    for medium in ("photo", "clip"):
        uploads = count_value(media.get(f"{medium}_uploads", 0), f"media.{medium}_uploads")
        views = count_value(media.get(f"{medium}_views", 0), f"media.{medium}_views")
        delivery = decimal_value(
            media.get(f"{medium}_delivery_cad", 0), f"media.{medium}_delivery_cad"
        )
        result[f"{medium}_delivery_cad"] = str(delivery)
        result[f"{medium}_cost_per_upload_cad"] = str(delivery / uploads) if uploads else None
        result[f"{medium}_cost_per_view_cad"] = str(delivery / views) if views else None
    return result


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "worksheet", type=Path, help="Local JSON file of aggregate monthly CAD inputs"
    )
    args = parser.parse_args()
    try:
        data = json.loads(args.worksheet.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("worksheet root must be a JSON object")
        result = calculate(data)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
