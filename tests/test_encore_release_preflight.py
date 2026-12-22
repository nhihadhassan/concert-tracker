from scripts.encore_release_preflight import inspect


def as_map(profile, env):
    return {message.split(":", 1)[0]: status for status, message in inspect(profile, env)}


def hosted_fixture():
    return {
        "ENCORE_COMMERCIAL_ENABLED": "true",
        "ENCORE_FRIENDS_ENABLED": "true",
        "ENCORE_AUTH_MODE": "clerk",
        "CLERK_ISSUER": "https://identity.example",
        "VITE_CLERK_PUBLISHABLE_KEY": "pk_test_example",
        "CLERK_SECRET_KEY": "example",
        "CLERK_APP_ORIGIN": "https://encore.example",
        "DATA_PROVIDER": "neon",
        "DATABASE_URL": "postgresql://fixture.example/encore",
        "ENCORE_R2_ACCOUNT_ID": "a" * 32,
        "ENCORE_R2_ACCESS_KEY_ID": "example",
        "ENCORE_R2_SECRET_ACCESS_KEY": "never-print",
        "ENCORE_R2_BUCKET": "encore-friends-preview-photos",
    }


def test_hosted_requires_exact_origin_and_isolated_bucket_configuration():
    complete = hosted_fixture()
    assert set(as_map("hosted-friends", complete).values()) == {"PASS"}
    complete["CLERK_APP_ORIGIN"] = "https://username@encore.example/path"
    complete["ENCORE_R2_BUCKET"] = "encore-photos"
    checks = as_map("hosted-friends", complete)
    assert checks["Clerk origin"] == "FAIL"
    assert checks["R2 bucket"] == "FAIL"


def test_partial_r2_fails_and_redacts_values():
    env = {"ENCORE_R2_SECRET_ACCESS_KEY": "never-print", "ENCORE_R2_BUCKET": "wrong"}
    checks = as_map("commercial-scaffold", env)
    assert checks["R2 configuration"] == "FAIL"
    assert checks["R2 bucket"] == "FAIL"
    assert all("never-print" not in message for _, message in inspect("commercial-scaffold", env))


def test_household_and_commercial_activation_checks():
    assert as_map("local-fixture", {"ENCORE_SEAT_VIEWS_ENABLED": "true"})["profile flags"] == "FAIL"
    assert as_map("local-fixture", {"ENCORE_CLIPS_ENABLED": "true"})["clips"] == "FAIL"
    hosted = as_map("hosted-friends", {"ENCORE_COMMERCIAL_ENABLED": "true"})
    assert hosted["commercial dependencies"] == "FAIL"
    assert hosted["media credentials"] == "FAIL"
    scaffold = as_map("commercial-scaffold", {"ENCORE_BILLING_ENABLED": "true"})
    assert scaffold["public release flags"] == "FAIL"
