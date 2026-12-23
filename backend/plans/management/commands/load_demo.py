"""Create (or refresh) the read-only demo apartment with its photos, video and furniture."""
import json
from pathlib import Path

from django.conf import settings
from django.core.files import File
from django.core.management.base import BaseCommand
from django.db import transaction

from plans import media
from plans.models import FurnitureItem, MediaFile, Project
from plans.schema import Plan

DEMO = Path(__file__).resolve().parents[2] / "demo"


class Command(BaseCommand):
    help = "Load the demo apartment (fixed id, read-only)."

    def add_arguments(self, parser):
        parser.add_argument("--no-media", action="store_true", help="skip photos and video")

    @transaction.atomic
    def handle(self, *args, no_media=False, **opts):
        pid = settings.WOHNPLAN["DEMO_PROJECT_ID"]
        plan = Plan.model_validate(json.loads((DEMO / "plan.json").read_text())).model_dump(mode="json")
        project, created = Project.objects.update_or_create(
            pk=pid, defaults={"name": "Dachgeschosswohnung (Demo)", "plan": plan, "plan_source": Project.Source.DEMO,
                              "read_only": True, "edit_key_hash": "-", "hints": {"tile": 0.5, "height": 2.52}})
        project.furniture.all().delete()
        FurnitureItem.objects.bulk_create([
            FurnitureItem(project=project, key=o["id"], type=o["t"], x=o["x"], z=o["z"], rotation=o.get("r", 0), width=o["w"],
                          depth=o["d"], height=o["h"], color=o.get("c", "#c9b9a6"), mirrored=bool(o.get("m")))
            for o in json.loads((DEMO / "furniture.json").read_text())
        ])
        if not no_media and not project.media.exists():
            for p in sorted((DEMO / "photos").glob("*.jpg")):
                clean = media.clean_photo(p.read_bytes())
                m = MediaFile(project=project, kind="photo", original_name=p.name, width=clean.width, height=clean.height)
                m.file.save(p.name, clean.content, save=False)
                m.bytes = m.file.size
                m.save()
            video = DEMO / "rundgang.mp4"
            if video.exists():
                m = MediaFile(project=project, kind="video", original_name=video.name, bytes=video.stat().st_size)
                with video.open("rb") as f:
                    m.file.save(video.name, File(f), save=False)
                info = media.probe_video(Path(m.file.path))
                m.width, m.height, m.duration = info["width"], info["height"], info["duration"]
                m.save()
        self.stdout.write(f"Demo {'angelegt' if created else 'aktualisiert'}: {project.id} ({len(plan['rooms'])} Räume, {project.furniture.count()} Möbel, {project.media.count()} Medien)")
