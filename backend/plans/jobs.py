"""Analysis queue worker.

PostgreSQL does the locking: several workers can run at once, each claims the
oldest queued job with SELECT … FOR UPDATE SKIP LOCKED, so a job is never
processed twice and no extra broker (Redis, RabbitMQ) is needed.
"""
from __future__ import annotations

import logging
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.core.files.base import ContentFile
from django.db import transaction
from django.utils import timezone

from . import ai, media
from .models import AnalysisJob, Frame, Project

log = logging.getLogger(__name__)
STALE = timedelta(minutes=15)


def claim() -> AnalysisJob | None:
    with transaction.atomic():
        job = (AnalysisJob.objects.select_for_update(skip_locked=True)
               .filter(status=AnalysisJob.Status.QUEUED).order_by("created_at").first())
        if job is None:
            return None
        job.status, job.started_at, job.stage = AnalysisJob.Status.RUNNING, timezone.now(), "Startet"
        job.attempts += 1
        job.save(update_fields=["status", "started_at", "stage", "attempts"])
        return job


def requeue_stale() -> int:
    """Jobs whose worker died (container restart) go back to the queue, at most three tries."""
    cutoff = timezone.now() - STALE
    old = AnalysisJob.objects.filter(status="running", started_at__lt=cutoff)
    n = old.filter(attempts__lt=3).update(status="queued", stage="Erneut eingereiht")
    old.filter(attempts__gte=3).update(status="failed", error="Zeitüberschreitung", finished_at=timezone.now())
    return n


def _stage(job: AnalysisJob, text: str) -> None:
    job.stage = text
    job.save(update_fields=["stage"])


def ensure_frames(project: Project) -> None:
    count = settings.WOHNPLAN["FRAMES_PER_VIDEO"]
    for m in project.media.filter(kind="video"):
        if m.frames.exists():
            continue
        for i, (t, jpg) in enumerate(media.extract_frames(Path(m.file.path), m.duration, count)):
            fr = Frame(project=project, media=m, time=t, position=i)
            fr.image.save("frame.jpg", ContentFile(jpg), save=True)


def collect_images(project: Project, limit: int) -> list[ai.ImageInput]:
    """Photos first (they are sharper), then video stills spread evenly over the rest of the budget."""
    out: list[ai.ImageInput] = []
    photos = list(project.media.filter(kind="photo"))
    for i, m in enumerate(photos[:limit], 1):
        out.append(ai.ImageInput(f"Foto {i}", media.clean_photo(Path(m.file.path).read_bytes(), 1280, 80).content.read()))
    frames = list(Frame.objects.filter(project=project).select_related("media"))
    room = limit - len(out)
    if room > 0 and frames:
        step = max(1, len(frames) / room)
        picked = [frames[int(i * step)] for i in range(min(room, len(frames)))]
        for fr in picked:
            mm, ss = divmod(int(fr.time), 60)
            out.append(ai.ImageInput(f"Videostandbild bei {mm}:{ss:02d}", Path(fr.image.path).read_bytes()))
    return out


def run(job: AnalysisJob, client=None) -> AnalysisJob:
    project = job.project
    try:
        _stage(job, "Bilder aus dem Video holen")
        ensure_frames(project)
        images = collect_images(project, settings.WOHNPLAN["MAX_IMAGES_PER_ANALYSIS"])
        if not images:
            raise ai.AIError("Keine verwertbaren Bilder")
        job.images_sent = len(images)
        _stage(job, f"KI liest {len(images)} Bilder")
        res = ai.call_claude(images, job.hints, client=client)
        with transaction.atomic():
            p = Project.objects.select_for_update().get(pk=project.pk)
            p.plan = res.plan.model_dump(mode="json")
            p.plan_source = Project.Source.AI
            p.plan_revision += 1
            p.save()
        job.status, job.stage = AnalysisJob.Status.DONE, "Fertig"
        job.model, job.input_tokens, job.output_tokens = res.model, res.input_tokens, res.output_tokens
        job.result = {"warnings": res.warnings, "reasoning": res.draft.reasoning, "attempts": res.attempts,
                      "questions": res.draft.questions}
    except (ai.AIError, media.MediaError) as exc:
        job.status, job.error = AnalysisJob.Status.FAILED, str(exc)
    except Exception as exc:  # keep the worker alive, log the details, show a short message
        log.exception("analysis %s failed", job.id)
        job.status, job.error = AnalysisJob.Status.FAILED, f"Interner Fehler: {type(exc).__name__}"
    job.finished_at = timezone.now()
    job.save()
    return job
