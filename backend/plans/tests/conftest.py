import io
import shutil
import subprocess
import tempfile
from types import SimpleNamespace

import pytest
from PIL import Image


@pytest.fixture(autouse=True)
def _isolated(settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
    settings.WOHNPLAN = {**settings.WOHNPLAN, "ANTHROPIC_API_KEY": "test-key", "FRAMES_PER_VIDEO": 4}
    from django.core.cache import cache

    cache.clear()


@pytest.fixture
def client():
    from rest_framework.test import APIClient

    return APIClient()


@pytest.fixture
def project(client):
    r = client.post("/api/projects", {"name": "Testwohnung"}, format="json")
    assert r.status_code == 201
    data = r.json()
    client.credentials(HTTP_X_EDIT_KEY=data["edit_key"])
    return data


def jpeg_with_gps(size=(800, 600)) -> bytes:
    im = Image.new("RGB", size, (180, 170, 160))
    exif = Image.Exif()
    exif[0x0110] = "Testkamera"  # Model
    exif[0x8825] = {2: (52.0, 31.0, 0.0)}  # GPS latitude
    exif[0x0112] = 6  # rotated 90°
    buf = io.BytesIO()
    im.save(buf, "JPEG", exif=exif)
    return buf.getvalue()


@pytest.fixture
def video_file(tmp_path):
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg missing")
    out = tmp_path / "flur.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10:duration=3",
                    "-pix_fmt", "yuv420p", str(out)], check=True)
    return out


GOOD_DRAFT = {
    "reasoning": "Maßstab über Bodenfliesen 50 cm.",
    "height": 2.5,
    "rooms": [
        {"id": "wz", "name": "Wohnzimmer", "type": "living", "poly": [[10, 10], [14, 10], [14, 14], [10, 14]],
         "confidence": 0.8, "evidence": [1]},
        {"id": "k", "name": "Küche", "type": "kitchen", "poly": [[14.12, 10], [17, 10], [17, 12.5], [14.12, 12.5]],
         "confidence": 0.6},
    ],
    "doors": [{"rooms": ["wz", "k"], "at": [14.06, 11], "width": 0.86, "opens_into": "k"},
              {"rooms": ["wz", "outside"], "at": [12, 14.1], "width": 0.9, "opens_into": "wz"},
              {"rooms": ["wz", "k"], "at": [30, 30], "opens_into": "k"}],
    "windows": [{"room": "wz", "at": [10, 12], "width": 1.2, "sill": 0.9, "top": 2.1}],
    "roof": {"sloped": True, "knee": 1.0, "pitch": 45, "eave_sides": ["top"],
             "skylights": [{"side": "top", "start": 11, "end": 11.8}]},
    "fixtures": [{"t": "radiator", "x": 10.1, "z": 12, "w": 0.1, "d": 0.8, "r": 90}],
    "questions": ["Bitte Länge der Küche messen."],
}


class FakeClient:
    """Stands in for anthropic.Anthropic: returns the queued tool inputs one after another."""

    def __init__(self, *inputs):
        self.inputs = list(inputs)
        self.calls = []
        self.messages = SimpleNamespace(create=self._create)

    def _create(self, **kw):
        self.calls.append(kw)
        block = SimpleNamespace(type="tool_use", id=f"tu{len(self.calls)}", name="submit_floor_plan", input=self.inputs.pop(0))
        return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=1000, output_tokens=500))
