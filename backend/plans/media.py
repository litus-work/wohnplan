"""Validating and cleaning uploads.

Photos are re-encoded with Pillow: that checks they really are images, applies
the EXIF rotation and drops all metadata (GPS position, camera serial) before
anything is stored or sent to the AI provider. Videos are probed with ffprobe and
reduced to a handful of stills with ffmpeg.
"""
from __future__ import annotations

import io
import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from django.core.files.base import ContentFile
from PIL import Image, ImageOps, UnidentifiedImageError

try:  # iPhone photos arrive as HEIC
    from pillow_heif import register_heif_opener

    register_heif_opener()
except ImportError:  # pragma: no cover
    pass

MAX_SIDE = 2048
FRAME_SIDE = 1280
Image.MAX_IMAGE_PIXELS = 60_000_000


class MediaError(ValueError):
    pass


@dataclass
class CleanPhoto:
    content: ContentFile
    width: int
    height: int


def clean_photo(data: bytes, max_side: int = MAX_SIDE, quality: int = 86) -> CleanPhoto:
    try:
        with Image.open(io.BytesIO(data)) as probe:
            probe.verify()
        im = Image.open(io.BytesIO(data))
        im = ImageOps.exif_transpose(im)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise MediaError("Datei ist kein lesbares Bild") from exc
    if im.mode not in ("RGB", "L"):
        im = im.convert("RGB")
    im.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    im.convert("RGB").save(out, "JPEG", quality=quality, optimize=False, progressive=True)  # no exif= → metadata gone
    return CleanPhoto(ContentFile(out.getvalue()), im.width, im.height)


def _need(tool: str) -> str:
    path = shutil.which(tool)
    if not path:
        raise MediaError(f"{tool} ist auf dem Server nicht installiert")
    return path


def probe_video(path: Path) -> dict:
    res = subprocess.run(
        [_need("ffprobe"), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True,
        timeout=60,
    )
    if res.returncode:
        raise MediaError("Video konnte nicht gelesen werden")
    info = json.loads(res.stdout or b"{}")
    streams = [s for s in info.get("streams", []) if s.get("codec_type") == "video"]
    if not streams:
        raise MediaError("Datei enthält keine Videospur")
    s = streams[0]
    duration = float(info.get("format", {}).get("duration") or s.get("duration") or 0)
    if not 1 <= duration <= 15 * 60:
        raise MediaError("Video muss zwischen 1 Sekunde und 15 Minuten lang sein")
    w, h = int(s.get("width", 0)), int(s.get("height", 0))
    rot = 0
    for side in s.get("side_data_list", []) or []:
        rot = int(side.get("rotation", 0) or 0)
    if abs(rot) == 90:
        w, h = h, w
    return {"duration": duration, "width": w, "height": h}


def extract_frames(path: Path, duration: float, count: int) -> list[tuple[float, bytes]]:
    """Evenly spaced stills, skipping the very start and end where the camera is still moving."""
    ffmpeg = _need("ffmpeg")
    times = [duration * (i + 0.5) / count for i in range(count)]
    frames: list[tuple[float, bytes]] = []
    with tempfile.TemporaryDirectory() as tmp:
        for i, t in enumerate(times):
            out = Path(tmp) / f"{i}.jpg"
            res = subprocess.run(
                [ffmpeg, "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(path), "-frames:v", "1",
                 "-vf", f"scale='min({FRAME_SIDE},iw)':-2", "-q:v", "3", str(out)],
                capture_output=True,
                timeout=60,
            )
            if res.returncode == 0 and out.exists() and out.stat().st_size > 1000:
                frames.append((round(t, 2), out.read_bytes()))
    if not frames:
        raise MediaError("Aus dem Video konnten keine Bilder gewonnen werden")
    return frames


def sniff_kind(name: str, head: bytes) -> str | None:
    """Decide by content, not by the extension the browser claims."""
    if head[:3] == b"\xff\xd8\xff" or head[:8] == b"\x89PNG\r\n\x1a\n" or head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "photo"
    if head[4:8] == b"ftyp":
        brand = head[8:12]
        if brand in (b"heic", b"heix", b"mif1", b"msf1", b"heim", b"heis"):
            return "photo"
        return "video"
    if head[:4] == b"\x1a\x45\xdf\xa3":  # webm / mkv
        return "video"
    return None
