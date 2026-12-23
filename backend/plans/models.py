"""Data model.

A Project is one apartment. Its floor plan lives in a JSONB column (validated by
plans.schema.Plan); everything with its own life cycle is a separate table:
uploaded media, the frames extracted from it, analysis jobs and furniture items.
"""
import hashlib
import hmac
import secrets
import uuid

from django.db import models
from django.db.models import Q


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


class Project(models.Model):
    class Source(models.TextChoices):
        EMPTY = "empty", "Leer"
        AI = "ai", "KI-Entwurf"
        EDITED = "edited", "Bearbeitet"
        DEMO = "demo", "Demo"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=80, default="Meine Wohnung")
    edit_key_hash = models.CharField(max_length=64)
    plan = models.JSONField(null=True, blank=True)
    plan_source = models.CharField(max_length=10, choices=Source.choices, default=Source.EMPTY)
    plan_revision = models.PositiveIntegerField(default=0)
    hints = models.JSONField(default=dict, blank=True)
    read_only = models.BooleanField(default=False, help_text="Demo: niemand darf ändern")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    @classmethod
    def create_with_key(cls, **kwargs) -> tuple["Project", str]:
        key = secrets.token_urlsafe(24)
        return cls.objects.create(edit_key_hash=_hash(key), **kwargs), key

    def check_key(self, key: str | None) -> bool:
        return bool(key) and not self.read_only and hmac.compare_digest(self.edit_key_hash, _hash(key))

    def __str__(self) -> str:
        return f"{self.name} ({self.id})"


def media_path(instance: "MediaFile", filename: str) -> str:
    ext = "jpg" if instance.kind == MediaFile.Kind.PHOTO else "mp4"
    return f"projects/{instance.project_id}/media/{uuid.uuid4().hex}.{ext}"


def frame_path(instance: "Frame", filename: str) -> str:
    return f"projects/{instance.project_id}/frames/{uuid.uuid4().hex}.jpg"


class MediaFile(models.Model):
    class Kind(models.TextChoices):
        PHOTO = "photo", "Foto"
        VIDEO = "video", "Video"

    project = models.ForeignKey(Project, related_name="media", on_delete=models.CASCADE)
    kind = models.CharField(max_length=5, choices=Kind.choices)
    file = models.FileField(upload_to=media_path)
    original_name = models.CharField(max_length=200, blank=True)
    bytes = models.PositiveBigIntegerField(default=0)
    width = models.PositiveIntegerField(default=0)
    height = models.PositiveIntegerField(default=0)
    duration = models.FloatField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]


class Frame(models.Model):
    """An image actually sent to the model: a cleaned photo, or a still taken from a video."""

    project = models.ForeignKey(Project, related_name="frames", on_delete=models.CASCADE)
    media = models.ForeignKey(MediaFile, related_name="frames", on_delete=models.CASCADE)
    image = models.ImageField(upload_to=frame_path)
    time = models.FloatField(default=0, help_text="Sekunde im Video")
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["media_id", "position"]


class AnalysisJob(models.Model):
    """Queue entry for the AI step. Workers claim jobs with SELECT … FOR UPDATE SKIP LOCKED."""

    class Status(models.TextChoices):
        QUEUED = "queued", "Wartet"
        RUNNING = "running", "Läuft"
        DONE = "done", "Fertig"
        FAILED = "failed", "Fehlgeschlagen"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(Project, related_name="jobs", on_delete=models.CASCADE)
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.QUEUED, db_index=True)
    stage = models.CharField(max_length=80, blank=True)
    hints = models.JSONField(default=dict, blank=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    error = models.TextField(blank=True)
    model = models.CharField(max_length=60, blank=True)
    input_tokens = models.PositiveIntegerField(default=0)
    output_tokens = models.PositiveIntegerField(default=0)
    images_sent = models.PositiveSmallIntegerField(default=0)
    result = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            # One active analysis per project keeps the cost predictable.
            models.UniqueConstraint(
                fields=["project"],
                condition=Q(status__in=["queued", "running"]),
                name="one_active_job_per_project",
            )
        ]


class FurnitureItem(models.Model):
    project = models.ForeignKey(Project, related_name="furniture", on_delete=models.CASCADE)
    key = models.CharField(max_length=40)
    type = models.CharField(max_length=24)
    x = models.FloatField()
    z = models.FloatField()
    rotation = models.FloatField(default=0)
    width = models.FloatField()
    depth = models.FloatField()
    height = models.FloatField()
    color = models.CharField(max_length=7, default="#c9b9a6")
    mirrored = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["project", "key"], name="unique_item_key_per_project")]
        ordering = ["id"]
