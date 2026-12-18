"""Optional FFmpeg compression for household clips."""

import shutil
import subprocess
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException


def available() -> bool:
    return bool(shutil.which("ffmpeg") or find_spec("imageio_ffmpeg"))


def compress(content: bytes, container: str, height: int, limit: int) -> bytes:
    executable = shutil.which("ffmpeg")
    if executable is None:
        if not find_spec("imageio_ffmpeg"):
            raise HTTPException(503, "Clip compression is unavailable on this host")
        from imageio_ffmpeg import get_ffmpeg_exe

        executable = get_ffmpeg_exe()

    width, bitrate = {720: (1280, "2500k"), 1080: (1920, "4500k")}[height]
    # Fit landscape and portrait clips without upscaling or changing their aspect ratio.
    long_edge, short_edge = "max(iw,ih)", "min(iw,ih)"
    ratio = f"min(1,min({width}/{long_edge},{height}/{short_edge}))"
    scale = f"scale=w='max(2,trunc(iw*{ratio}/2)*2)':h='max(2,trunc(ih*{ratio}/2)*2)'"
    with TemporaryDirectory(prefix="encore-clip-") as directory:
        source = Path(directory) / "source"
        output = Path(directory) / "clip.mp4"
        source.write_bytes(content)
        try:
            subprocess.run(
                [
                    executable,
                    "-nostdin",
                    "-loglevel",
                    "error",
                    "-threads",
                    "2",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-f",
                    container,
                    "-i",
                    str(source),
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a:0?",
                    "-map_metadata",
                    "-1",
                    "-map_metadata:s",
                    "-1",
                    "-map_chapters",
                    "-1",
                    "-filter_threads",
                    "1",
                    "-vf",
                    scale,
                    "-threads",
                    "2",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "24",
                    "-maxrate",
                    bitrate,
                    "-bufsize",
                    bitrate,
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "96k",
                    "-movflags",
                    "+faststart",
                    "-fs",
                    str(limit + 2_000_000),
                    str(output),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=90,
                check=True,
            )
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(
                422, "This clip took too long to compress. Trim it and try again."
            ) from exc
        except subprocess.CalledProcessError as exc:
            raise HTTPException(415, "This clip could not be processed") from exc
        except OSError as exc:
            raise HTTPException(503, "Clip compression is unavailable on this host") from exc
        if output.stat().st_size > limit:
            raise HTTPException(413, "The compressed clip exceeds 50 MB. Trim it and try again.")
        compressed = output.read_bytes()
        if not compressed:
            raise HTTPException(415, "This clip could not be processed")
        return compressed
