import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image

from plans import jobs
from plans.models import AnalysisJob, Project

from .conftest import GOOD_DRAFT, FakeClient, jpeg_with_gps

pytestmark = pytest.mark.django_db
PLAN = {"rooms": [{"id": "a", "name": "Zimmer", "poly": [[0, 0], [4, 0], [4, 3], [0, 3]]}]}


def upload(client, pid, *files):
    return client.post(f"/api/projects/{pid}/media", {"files": list(files)}, format="multipart")


def test_create_and_read_project(client):
    r = client.post("/api/projects", {"name": "Dachwohnung"}, format="json")
    assert r.status_code == 201 and len(r.json()["edit_key"]) > 20
    pid = r.json()["id"]
    got = client.get(f"/api/projects/{pid}").json()
    assert got["name"] == "Dachwohnung" and "edit_key" not in got and got["plan"] is None


def test_changes_need_the_edit_key(client, project):
    pid = project["id"]
    client.credentials()
    assert client.patch(f"/api/projects/{pid}", {"name": "x"}, format="json").status_code == 403
    client.credentials(HTTP_X_EDIT_KEY="falsch")
    assert client.patch(f"/api/projects/{pid}", {"name": "x"}, format="json").status_code == 403
    assert client.delete(f"/api/projects/{pid}").status_code == 403


def test_plan_save_validates_and_detects_conflicts(client, project):
    pid = project["id"]
    bad = client.patch(f"/api/projects/{pid}", {"plan": {"rooms": []}}, format="json")
    assert bad.status_code == 400 and bad.json()["details"]
    ok = client.patch(f"/api/projects/{pid}", {"plan": PLAN, "base_revision": 0}, format="json")
    assert ok.status_code == 200 and ok.json()["plan_revision"] == 1 and ok.json()["areas"] == {"a": 12.0}
    stale = client.patch(f"/api/projects/{pid}", {"plan": PLAN, "base_revision": 0}, format="json")
    assert stale.status_code == 409


def test_photo_upload_strips_metadata_and_rotates(client, project):
    r = upload(client, project["id"], SimpleUploadedFile("IMG_1.jpg", jpeg_with_gps(), "image/jpeg"))
    assert r.status_code == 201, r.json()
    m = Project.objects.get(pk=project["id"]).media.get()
    with Image.open(m.file.path) as im:
        assert (im.width, im.height) == (600, 800)  # EXIF orientation applied
        assert not im.getexif()  # GPS, camera model gone


def test_upload_rejects_fake_files(client, project):
    fake = SimpleUploadedFile("photo.jpg", b"<?php echo 'hi'; ?>", "image/jpeg")
    r = upload(client, project["id"], fake)
    assert r.status_code == 400 and "Nur Fotos" in r.json()["errors"][0]["error"]
    broken = SimpleUploadedFile("x.jpg", b"\xff\xd8\xff" + b"0" * 100, "image/jpeg")
    assert "kein lesbares Bild" in upload(client, project["id"], broken).json()["errors"][0]["error"]


def test_video_upload_and_full_analysis(client, project, video_file):
    pid = project["id"]
    with open(video_file, "rb") as f:
        r = upload(client, pid, SimpleUploadedFile("flur.mp4", f.read(), "video/mp4"),
                   SimpleUploadedFile("a.jpg", jpeg_with_gps(), "image/jpeg"))
    assert r.status_code == 201 and len(r.json()["media"]) == 2
    assert r.json()["media"][0]["duration"] == 3.0

    r = client.post(f"/api/projects/{pid}/analyze", {"hints": {"tile": "0.5", "height": "abc", "notes": "DG"}}, format="json")
    assert r.status_code == 202
    again = client.post(f"/api/projects/{pid}/analyze", {}, format="json")
    assert again.status_code == 200 and again.json()["id"] == r.json()["id"]  # one active job per project

    job = jobs.claim()
    assert job and jobs.claim() is None  # locked/claimed only once
    fake = FakeClient(GOOD_DRAFT)
    job = jobs.run(job, client=fake)
    assert job.status == "done", job.error
    images = [c for c in fake.calls[0]["messages"][0]["content"] if c["type"] == "image"]
    assert len(images) == 1 + 4  # one photo + 4 video stills
    assert job.hints["tile"] == 0.5 and "height" not in job.hints

    got = client.get(f"/api/projects/{pid}").json()
    assert got["plan_source"] == "ai" and len(got["plan"]["rooms"]) == 2
    assert got["job"]["status"] == "done" and got["job"]["tokens"] == {"in": 1000, "out": 500}
    assert client.get(f"/api/jobs/{job.id}").json()["warnings"]


def test_failed_ai_marks_job_failed(client, project):
    pid = project["id"]
    upload(client, pid, SimpleUploadedFile("a.jpg", jpeg_with_gps(), "image/jpeg"))
    client.post(f"/api/projects/{pid}/analyze", {}, format="json")
    broken = {**GOOD_DRAFT, "rooms": []}
    job = jobs.run(jobs.claim(), client=FakeClient(broken, broken))
    assert job.status == "failed" and "zweimal" in job.error
    assert Project.objects.get(pk=pid).plan is None


def test_analyze_needs_media_and_api_key(client, project, settings):
    pid = project["id"]
    assert client.post(f"/api/projects/{pid}/analyze", {}, format="json").status_code == 400
    upload(client, pid, SimpleUploadedFile("a.jpg", jpeg_with_gps(), "image/jpeg"))
    settings.WOHNPLAN = {**settings.WOHNPLAN, "ANTHROPIC_API_KEY": ""}
    assert client.post(f"/api/projects/{pid}/analyze", {}, format="json").status_code == 503


def test_furniture_crud(client, project):
    pid = project["id"]
    url = f"/api/projects/{pid}/furniture/bett1"
    item = {"t": "bed90", "x": 1.2, "z": 2, "r": 90, "w": 0.96, "d": 2.06, "h": 0.85, "c": "#b7a68c"}
    assert client.put(url, item, format="json").status_code == 200
    assert client.put(url, {**item, "x": 1.5, "m": True}, format="json").json()["x"] == 1.5
    assert client.put(f"/api/projects/{pid}/furniture/x", {**item, "t": "rakete"}, format="json").status_code == 400
    assert client.put(f"/api/projects/{pid}/furniture/y", {**item, "c": "red"}, format="json").status_code == 400
    lst = client.get(f"/api/projects/{pid}/furniture").json()
    assert len(lst) == 1 and lst[0]["id"] == "bett1" and lst[0]["m"] is True
    assert client.delete(url).status_code == 204 and client.get(f"/api/projects/{pid}/furniture").json() == []


def test_demo_is_read_only(client, settings):
    p, key = Project.create_with_key(name="Demo", read_only=True)
    settings.WOHNPLAN = {**settings.WOHNPLAN, "DEMO_PROJECT_ID": str(p.id)}
    assert client.get("/api/demo").json()["read_only"] is True
    client.credentials(HTTP_X_EDIT_KEY=key)
    assert client.patch(f"/api/projects/{p.id}", {"name": "x"}, format="json").status_code == 403


def test_delete_removes_files(client, project):
    pid = project["id"]
    upload(client, pid, SimpleUploadedFile("a.jpg", jpeg_with_gps(), "image/jpeg"))
    path = Project.objects.get(pk=pid).media.get().file.path
    assert client.delete(f"/api/projects/{pid}").status_code == 204
    import os

    assert not os.path.exists(path) and not Project.objects.filter(pk=pid).exists()


def test_stale_running_job_is_requeued(project):
    from datetime import timedelta

    from django.utils import timezone

    j = AnalysisJob.objects.create(project_id=project["id"], status="running", attempts=1,
                                   started_at=timezone.now() - timedelta(hours=1))
    assert jobs.requeue_stale() == 1
    j.refresh_from_db()
    assert j.status == "queued"


def test_cors_allows_configured_frontend(client, settings):
    settings.CORS_ALLOWED_ORIGINS = ["https://wohnplan.pages.dev"]
    r = client.options("/api/health", HTTP_ORIGIN="https://wohnplan.pages.dev",
                       HTTP_ACCESS_CONTROL_REQUEST_METHOD="PUT", HTTP_ACCESS_CONTROL_REQUEST_HEADERS="x-edit-key")
    assert r["Access-Control-Allow-Origin"] == "https://wohnplan.pages.dev"
    assert "x-edit-key" in r["Access-Control-Allow-Headers"]
    r = client.get("/api/health", HTTP_ORIGIN="https://evil.example")
    assert "Access-Control-Allow-Origin" not in r
