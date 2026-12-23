from rest_framework import serializers

from .catalog import TYPES
from .models import AnalysisJob, FurnitureItem, MediaFile, Project
from .schema import area


class FurnitureSerializer(serializers.ModelSerializer):
    """Short field names match the viewer: t, x, z, r, w, d, h, c, m."""

    id = serializers.CharField(source="key", read_only=True)
    t = serializers.ChoiceField(source="type", choices=sorted(TYPES))
    x = serializers.FloatField(min_value=-5, max_value=200)
    z = serializers.FloatField(min_value=-5, max_value=200)
    r = serializers.FloatField(source="rotation", min_value=-3600, max_value=3600, default=0)
    w = serializers.FloatField(source="width", min_value=0.05, max_value=6)
    d = serializers.FloatField(source="depth", min_value=0.05, max_value=6)
    h = serializers.FloatField(source="height", min_value=0.01, max_value=3)
    c = serializers.RegexField(r"^#[0-9a-fA-F]{6}$", source="color", default="#c9b9a6")
    m = serializers.BooleanField(source="mirrored", default=False)

    class Meta:
        model = FurnitureItem
        fields = ["id", "t", "x", "z", "r", "w", "d", "h", "c", "m"]
        validators = []

    def validate(self, data):
        key = str(self.initial_data.get("key", ""))
        if not key or len(key) > 40 or not all(c.isalnum() or c in "_-" for c in key):
            raise serializers.ValidationError({"id": "Ungültige ID"})
        data["key"] = key
        return data


def media_json(m: MediaFile, request) -> dict:
    return {"id": m.id, "kind": m.kind, "url": request.build_absolute_uri(m.file.url) if request else m.file.url,
            "name": m.original_name, "bytes": m.bytes, "width": m.width, "height": m.height,
            "duration": round(m.duration, 1)}


def job_json(job: AnalysisJob | None) -> dict | None:
    if job is None:
        return None
    return {"id": str(job.id), "status": job.status, "stage": job.stage, "error": job.error,
            "model": job.model, "images": job.images_sent, "tokens": {"in": job.input_tokens, "out": job.output_tokens},
            "warnings": (job.result or {}).get("warnings", []), "reasoning": (job.result or {}).get("reasoning", ""),
            "created_at": job.created_at, "finished_at": job.finished_at}


def project_json(p: Project, request) -> dict:
    plan = p.plan
    return {
        "id": str(p.id), "name": p.name, "read_only": p.read_only, "plan": plan, "plan_source": p.plan_source,
        "plan_revision": p.plan_revision, "hints": {k: v for k, v in (p.hints or {}).items() if k != "name"},
        "areas": {r["id"]: round(abs(area([tuple(x) for x in r["poly"]])), 2) for r in (plan or {}).get("rooms", [])},
        "media": [media_json(m, request) for m in p.media.all()],
        "job": job_json(p.jobs.order_by("-created_at").first()),
        "furniture": FurnitureSerializer(p.furniture.all(), many=True).data,
        "created_at": p.created_at, "updated_at": p.updated_at,
    }
