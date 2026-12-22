from io import BytesIO
from types import SimpleNamespace

import pillow_heif
import pytest
from fastapi import HTTPException
from PIL import Image

from backend.encore_media import _prepare_photo


def _photo(kind: str) -> bytes:
    image, output = Image.new("RGB", (2400, 1200), "orange"), BytesIO()
    if kind == "HEIC":
        pillow_heif.from_pillow(image).save(output)
    elif kind == "MPO":
        gain_map = Image.new("RGB", (600, 300), "grey")
        image.save(output, "MPO", save_all=True, append_images=[gain_map])
    else:
        image.save(output, kind)
    return output.getvalue()


@pytest.mark.parametrize("kind", ["JPEG", "MPO", "HEIC", "PNG", "WEBP"])
def test_phone_photos_become_plain_jpegs(kind):
    content = _prepare_photo(SimpleNamespace(file=BytesIO(_photo(kind))), "compact")
    with Image.open(BytesIO(content)) as saved:
        assert saved.format == "JPEG"
        assert saved.size == (1600, 800)
        assert not saved.getexif()


def test_other_image_formats_are_refused():
    with pytest.raises(HTTPException) as refused:
        _prepare_photo(SimpleNamespace(file=BytesIO(_photo("GIF"))), "compact")
    assert refused.value.status_code == 415
