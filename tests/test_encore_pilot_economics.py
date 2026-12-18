from decimal import Decimal

import pytest

from scripts.encore_pilot_economics import calculate


def test_monthly_contribution_recognizes_annual_supporters_and_separates_media():
    result = calculate(
        {
            "monthly_supporters": 2,
            "annual_supporters": 3,
            "referral_commissions_cad": "7.25",
            "active_members": 5,
            "expenses_cad": {"hosting": "10.00", "support": "2.50"},
            "media": {
                "photo_uploads": 2,
                "photo_views": 4,
                "photo_delivery_cad": "3.00",
                "clip_uploads": 1,
                "clip_views": 0,
                "clip_delivery_cad": "2.00",
            },
        }
    )
    assert Decimal(result["supporter_revenue_monthly_cad"]) == Decimal("20")
    assert Decimal(result["net_monthly_contribution_cad"]) == Decimal("14.75")
    assert Decimal(result["cost_per_active_member_cad"]) == Decimal("2.5")
    assert Decimal(result["photo_cost_per_upload_cad"]) == Decimal("1.5")
    assert Decimal(result["photo_cost_per_view_cad"]) == Decimal("0.75")
    assert result["clip_cost_per_view_cad"] is None


def test_zero_denominators_report_unavailable_rates():
    result = calculate({"expenses_cad": {"hosting": 0}})
    assert result["cost_per_active_member_cad"] is None
    assert result["photo_cost_per_upload_cad"] is None
    assert result["clip_cost_per_view_cad"] is None


@pytest.mark.parametrize("bad", [-1, "NaN", "Infinity", True, "not-money"])
def test_rejects_invalid_money(bad):
    with pytest.raises(ValueError):
        calculate({"expenses_cad": {"hosting": bad}})


def test_rejects_fractional_counts():
    with pytest.raises(ValueError, match="whole number"):
        calculate({"active_members": 1.5})
