import json
import re
from pathlib import Path

from fastapi.testclient import TestClient

from backend.server import app

ROOT = Path(__file__).resolve().parents[1]


def test_unknown_pages_get_the_styled_404_without_signing_in() -> None:
    client = TestClient(app)

    for path in ("/nope", "/a/b/c", "/v1"):
        response = client.get(path)
        assert response.status_code == 404
        assert "This page missed the encore." in response.text


def test_every_public_file_is_routed_to_the_frontend() -> None:
    rewrites = json.loads((ROOT / "vercel.json").read_text())["rewrites"]
    source = next(row["source"] for row in rewrites if row["source"].startswith("/:file("))
    listed = re.compile(source.removeprefix("/:file(").removesuffix(")"))

    names = [path.name for path in (ROOT / "frontend" / "public").iterdir()]
    assert [name for name in [*names, "index.html"] if not listed.fullmatch(name)] == []
