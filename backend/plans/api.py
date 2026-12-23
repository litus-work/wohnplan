"""REST API.

There are no user accounts: whoever creates a project gets an edit key once and
sends it as `X-Edit-Key` for every change. Reading works with the project id
alone (an unguessable UUID), so a plan can be shared by link.
"""
from __future__ import annotations

import logging
from pathlib import Path

from django.conf import settings
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from pydantic import ValidationError
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.exceptions import APIException, PermissionDenied
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import exception_handler as drf_handler

from . import media as M
from .models import AnalysisJob, MediaFile, Project
from .schema import Plan
from .serializers import FurnitureSerializer, job_json, media_json, project_json

log = logging.getLogger(__name__)


def exception_handler(exc, ctx):
    resp = drf_handler(exc, ctx)
    if resp is not None and isinstance(resp.data, dict) and "detail" in resp.data:
        resp.data = {"error": str(resp.data["detail"])}
    return resp


class Conflict(APIException):
    status_code = 409
    default_detail = "Der Plan wurde inzwischen geändert. Bitte neu laden."


def scoped(view, scope: str) -> None:
    """Rate-limit a function view under a scope from REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']."""
    view.cls.throttle_classes = [ScopedRateThrottle]
    view.cls.throttle_scope = scope


def editable(request, project: Project) -> None:
    if project.read_only:
        raise PermissionDenied("Das Demo-Projekt kann nicht geändert werden")
    if not project.check_key(request.headers.get("X-Edit-Key")):
        raise PermissionDenied("Kein gültiger Bearbeitungsschlüssel")


def _project(pid) -> Project:
    return get_object_or_404(Project, pk=pid)


@api_view(["GET"])
def health(request):
    return Response({"ok": True})


@api_view(["POST"])
def create_project(request):
    name = str(request.data.get("name") or "Meine Wohnung")[:80]
    project, key = Project.create_with_key(name=name)
    data = project_json(project, request)
    data["edit_key"] = key
    return Response(data, status=status.HTTP_201_CREATED)


scoped(create_project, "create")


@api_view(["GET", "PATCH", "DELETE"])
def project_detail(request, pid):
    project = _project(pid)
    if request.method == "GET":
        return Response(project_json(project, request))
    editable(request, project)
    if request.method == "DELETE":
        for m in project.media.all():
            m.file.delete(save=False)
        for f in project.frames.all():
            f.image.delete(save=False)
        project.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    with transaction.atomic():
        project = Project.objects.select_for_update().get(pk=project.pk)
        if "name" in request.data:
            project.name = str(request.data["name"])[:80] or project.name
        if "plan" in request.data:
            base = request.data.get("base_revision")
            if base is not None and int(base) != project.plan_revision:
                raise Conflict()
            try:
                plan = Plan.model_validate(request.data["plan"])
            except ValidationError as exc:
                return Response({"error": "Plan ist ungültig", "details": _errors(exc)}, status=400)
            project.plan = plan.model_dump(mode="json")
            project.plan_revision += 1
            if project.plan_source in (Project.Source.EMPTY, Project.Source.AI):
                project.plan_source = Project.Source.EDITED
        project.save()
    return Response(project_json(project, request))


def _errors(exc: ValidationError) -> list[str]:
    return [f"{'.'.join(str(x) for x in e['loc'])}: {e['msg']}" for e in exc.errors()[:10]]


@api_view(["POST"])
def upload_media(request, pid):
    project = _project(pid)
    editable(request, project)
    cfg = settings.WOHNPLAN
    files = request.FILES.getlist("files")
    if not files:
        return Response({"error": "Keine Dateien empfangen"}, status=400)
    if project.media.count() + len(files) > cfg["MAX_FILES_PER_PROJECT"]:
        return Response({"error": f"Höchstens {cfg['MAX_FILES_PER_PROJECT']} Dateien pro Wohnung"}, status=400)
    created, errors = [], []
    for f in files:
        try:
            created.append(_store_upload(project, f, cfg))
        except M.MediaError as exc:
            errors.append({"file": f.name[:200], "error": str(exc)})
    return Response({"media": [_media(m, request) for m in created], "errors": errors},
                    status=201 if created else 400)


scoped(upload_media, "upload")


def _store_upload(project: Project, f, cfg) -> MediaFile:
    head = f.read(16)
    f.seek(0)
    kind = M.sniff_kind(f.name, head)
    if kind == "photo":
        if f.size > cfg["MAX_PHOTO_BYTES"]:
            raise M.MediaError("Foto ist größer als 15 MB")
        clean = M.clean_photo(f.read())
        m = MediaFile(project=project, kind="photo", original_name=f.name[:200], width=clean.width, height=clean.height)
        m.file.save("photo.jpg", clean.content, save=False)
        m.bytes = m.file.size
        m.save()
        return m
    if kind == "video":
        if f.size > cfg["MAX_VIDEO_BYTES"]:
            raise M.MediaError("Video ist größer als 200 MB")
        m = MediaFile(project=project, kind="video", original_name=f.name[:200], bytes=f.size)
        m.file.save("video.mp4", f, save=False)
        try:
            info = M.probe_video(_path(m))
        except M.MediaError:
            m.file.delete(save=False)
            raise
        m.width, m.height, m.duration = info["width"], info["height"], info["duration"]
        m.save()
        return m
    raise M.MediaError("Nur Fotos (JPEG, PNG, WebP, HEIC) und Videos (MP4, MOV, WebM)")


def _path(m: MediaFile) -> Path:
    return Path(m.file.path)


def _media(m: MediaFile, request) -> dict:
    return media_json(m, request)


@api_view(["DELETE"])
def delete_media(request, pid, mid):
    project = _project(pid)
    editable(request, project)
    m = get_object_or_404(MediaFile, pk=mid, project=project)
    for fr in m.frames.all():
        fr.image.delete(save=False)
    m.file.delete(save=False)
    m.delete()
    return Response(status=204)


@api_view(["POST"])
def analyze(request, pid):
    project = _project(pid)
    editable(request, project)
    if not project.media.exists():
        return Response({"error": "Bitte zuerst Fotos oder ein Video hochladen"}, status=400)
    if not settings.WOHNPLAN["ANTHROPIC_API_KEY"] and not settings.WOHNPLAN.get("FAKE_AI"):
        return Response({"error": "Die KI-Analyse ist auf diesem Server nicht eingerichtet"}, status=503)
    raw = request.data.get("hints") or {}
    hints = {}
    for k, lo, hi in (("tile", 0.1, 1.5), ("height", 1.8, 5)):
        try:
            v = float(raw.get(k)) if raw.get(k) not in (None, "") else None
        except (TypeError, ValueError):
            v = None
        if v is not None and lo <= v <= hi:
            hints[k] = v
    if str(raw.get("rooms", "")).isdigit():
        hints["rooms"] = min(int(raw["rooms"]), 20)
    if raw.get("notes"):
        hints["notes"] = str(raw["notes"])[:1500]
    hints["name"] = project.name
    try:
        with transaction.atomic():
            job = AnalysisJob.objects.create(project=project, hints=hints)
    except IntegrityError:
        job = project.jobs.filter(status__in=["queued", "running"]).first()
        return Response(job_json(job), status=200)
    project.hints = hints
    project.save(update_fields=["hints", "updated_at"])
    return Response(job_json(job), status=202)


scoped(analyze, "analyze")


@api_view(["GET"])
def job_detail(request, jid):
    return Response(job_json(get_object_or_404(AnalysisJob, pk=jid)))


@api_view(["GET"])
def furniture_list(request, pid):
    project = _project(pid)
    return Response(FurnitureSerializer(project.furniture.all(), many=True).data)


@api_view(["PUT", "DELETE"])
def furniture_item(request, pid, key):
    project = _project(pid)
    editable(request, project)
    if request.method == "DELETE":
        project.furniture.filter(key=key).delete()
        return Response(status=204)
    item = project.furniture.filter(key=key).first()
    if item is None and project.furniture.count() >= 300:
        return Response({"error": "Höchstens 300 Möbelstücke"}, status=400)
    ser = FurnitureSerializer(item, data={**request.data, "key": key})
    ser.is_valid(raise_exception=True)
    ser.save(project=project)
    return Response(ser.data)


@api_view(["GET"])
def demo(request):
    project = get_object_or_404(Project, pk=settings.WOHNPLAN["DEMO_PROJECT_ID"])
    return Response(project_json(project, request))
