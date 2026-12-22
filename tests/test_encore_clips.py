import struct

import pytest
from fastapi import HTTPException

from backend.encore_clips import check_clip


def box(kind: bytes, *parts: bytes) -> bytes:
    content = b"".join(parts)
    return struct.pack(">I4s", len(content) + 8, kind) + content


def mp4(seconds, *, video=b"avc1", audio=b"mp4a", udta=False, order="fmd") -> bytes:
    """Just enough of an MP4 to describe its length, formats and extra data."""

    def track(codec):
        table = box(b"stsd", struct.pack(">II", 0, 1), box(codec, bytes(20)))
        return box(b"trak", box(b"tkhd"), box(b"mdia", box(b"minf", box(b"stbl", table))))

    movie = [box(b"mvhd", struct.pack(">IIIII", 0, 0, 0, 1000, int(seconds * 1000)))]
    movie += [track(codec) for codec in (video, audio) if codec]
    if udta:
        movie.append(box(b"udta", b"+43.6426-079.3871/"))
    parts = {
        "f": box(b"ftyp", b"isom"),
        "m": box(b"moov", *movie),
        "d": box(b"mdat", bytes(500)),
    }
    return b"".join(parts[name] for name in order)


@pytest.mark.parametrize("content", [mp4(30), mp4(30.5), mp4(4, audio=None)])
def test_converted_clips_pass(content):
    check_clip(content, len(content))
    # The checker only needs the start of a large file.
    check_clip(content[:-400], len(content))


@pytest.mark.parametrize(
    "content, status",
    [
        (mp4(32), 413),
        (mp4(10, udta=True), 415),  # Location
        (mp4(10, video=b"hvc1"), 415),  # Plays on Apple devices only
        (mp4(10, video=None), 415),
        (mp4(10, order="fdm"), 415),
        (mp4(10) + box(b"uuid", b"extra"), 415),
        (b"<html>not a video</html>", 415),
        (b"", 415),
        (bytes(5000), 415),
    ],
)
def test_other_files_are_refused(content, status):
    with pytest.raises(HTTPException) as refused:
        check_clip(content, len(content))
    assert refused.value.status_code == status
