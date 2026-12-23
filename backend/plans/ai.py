"""Floor plan draft from photos with Claude.

The model does not get the full storage schema. It fills a smaller, more
forgiving *draft* (rooms as polygons, doors as "between room A and B at point
P"), which this module turns into a valid Plan deterministically. If the result
does not validate, the error goes back to the model once as a tool error so it
can correct itself.
"""
from __future__ import annotations

import base64
import logging
import math
from dataclasses import dataclass, field
from typing import Literal

from django.conf import settings
from pydantic import BaseModel, Field, ValidationError

from .schema import Door, Fixture, Plan, Point, Roof, Room, Skylight, Window, area

log = logging.getLogger(__name__)
TOOL = "submit_floor_plan"
Side = Literal["top", "bottom", "left", "right"]


class DraftRoom(BaseModel):
    id: str = Field(description="short id like 'k' or 'bed1'")
    name: str = Field(description="German room name, e.g. 'Küche', 'Schlafzimmer 1'")
    type: Literal["living", "bedroom", "kitchen", "bath", "hall", "other"]
    poly: list[Point] = Field(description="outline in metres, clockwise or counter-clockwise, x right, z down")
    floor: Literal["vinyl", "tile", "wood"] = "vinyl"
    confidence: float = Field(ge=0, le=1, description="how sure you are about size and shape")
    evidence: list[int] = Field(default_factory=list, description="numbers of the images showing this room")
    note: str = Field(default="", description="what the size is based on, in German, one sentence")


class DraftDoor(BaseModel):
    rooms: list[str] = Field(description="the two room ids it connects, or one room id and 'outside'")
    at: Point = Field(description="middle of the door opening on the wall, metres")
    width: float = 0.86
    opens_into: str = Field(description="room id the leaf swings into")
    glass: bool = False


class DraftWindow(BaseModel):
    room: str
    at: Point = Field(description="middle of the window on the outer wall")
    width: float
    sill: float = 0.9
    top: float = 2.1


class DraftSkylight(BaseModel):
    side: Side
    start: float = Field(description="position along that side where the roof window starts, metres")
    end: float


class DraftRoof(BaseModel):
    sloped: bool = Field(description="true if ceilings slope down to low walls (attic flat)")
    knee: float = Field(default=1.0, description="height of the low wall under the slope")
    pitch: float = Field(default=45, description="slope angle in degrees")
    eave_sides: list[Side] = Field(default_factory=list, description="sides of the plan's bounding box where the roof comes down")
    skylights: list[DraftSkylight] = Field(default_factory=list)


class DraftFixture(BaseModel):
    t: Literal["radiator", "bathtub", "shower", "wc", "basin", "boiler"]
    x: float
    z: float
    w: float
    d: float
    r: float = Field(default=0, description="rotation in degrees")


class Draft(BaseModel):
    reasoning: str = Field(description="brief: how rooms connect and where the scale comes from (German, max 6 sentences)")
    height: float = Field(default=2.5, description="flat ceiling height in metres")
    rooms: list[DraftRoom]
    doors: list[DraftDoor] = Field(default_factory=list)
    windows: list[DraftWindow] = Field(default_factory=list)
    roof: DraftRoof | None = None
    fixtures: list[DraftFixture] = Field(default_factory=list)
    questions: list[str] = Field(default_factory=list, description="what the user should measure or check, German, max 5")


SYSTEM = """You turn photos and video stills of an empty or furnished apartment into a floor plan draft.

Coordinates: metres, x to the right and z downwards on the plan, origin at the top-left corner of the
apartment. Rooms are polygons of their floor area (inside the walls). Leave real wall thickness between
neighbouring rooms: about 0.10–0.15 m for interior walls, so shared walls are parallel edges with that gap.
Rooms must not overlap. Most rooms are rectangles; use more corners only where the photos show a corner,
a chimney, a niche or a diagonal wall.

Scale: derive sizes from things of known size and say which you used: floor tiles (use the tile size the
user gives), doors (leaf about 0.86 m wide, 2.0 m high), sockets (8 cm frames, often 30 cm above floor),
radiators, kitchen worktops (60 cm deep, 90 cm high), tiles on walls, ceiling height. Count tiles when you
can see them. Do not invent precision: round to 5 cm and lower the confidence where a room is barely seen.

Topology matters more than exact sizes: every room reachable through doors, doors on shared walls,
windows on outer walls. Attic flats: mark the sides where the roof comes down; the low wall height is the
knee height. Add fixed fixtures you can see (radiators, bath, WC, basin, boiler) because furniture
planning has to avoid them. Names in German. If something is unclear, still give your best complete plan
and list what to measure in `questions`. Always answer by calling the tool."""


@dataclass
class ImageInput:
    label: str
    jpeg: bytes


@dataclass
class AIResult:
    plan: Plan
    draft: Draft
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    attempts: int = 1
    warnings: list[str] = field(default_factory=list)


class AIError(RuntimeError):
    pass


def hints_text(h: dict) -> str:
    parts = []
    if h.get("tile"):
        parts.append(f"Floor tiles are {float(h['tile']) * 100:.0f} × {float(h['tile']) * 100:.0f} cm.")
    if h.get("height"):
        parts.append(f"Ceiling height is {float(h['height']):.2f} m.")
    if h.get("rooms"):
        parts.append(f"The apartment has {int(h['rooms'])} rooms plus kitchen/bath/hall.")
    if h.get("notes"):
        parts.append("Notes from the owner: " + str(h["notes"])[:1500])
    return " ".join(parts) or "No extra information from the owner."


def call_claude(images: list[ImageInput], hints: dict, client=None) -> AIResult:
    from anthropic import Anthropic  # imported lazily so tests run without network

    cfg = settings.WOHNPLAN
    if client is None:
        if not cfg["ANTHROPIC_API_KEY"]:
            raise AIError("ANTHROPIC_API_KEY ist nicht gesetzt")
        client = Anthropic(api_key=cfg["ANTHROPIC_API_KEY"], timeout=180, max_retries=2)
    content: list[dict] = []
    for i, im in enumerate(images, 1):
        content.append({"type": "text", "text": f"Bild {i}: {im.label}"})
        content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                                      "data": base64.b64encode(im.jpeg).decode()}})
    content.append({"type": "text", "text": hints_text(hints) + "\nCreate the floor plan draft now."})
    messages: list[dict] = [{"role": "user", "content": content}]
    tool = {"name": TOOL, "description": "Submit the complete floor plan draft.", "input_schema": Draft.model_json_schema()}
    used_in = used_out = 0
    last_error = ""
    for attempt in (1, 2):
        resp = client.messages.create(
            model=cfg["ANTHROPIC_MODEL"], max_tokens=12000, system=SYSTEM, tools=[tool],
            tool_choice={"type": "tool", "name": TOOL}, messages=messages,
        )
        used_in += getattr(resp.usage, "input_tokens", 0)
        used_out += getattr(resp.usage, "output_tokens", 0)
        block = next((b for b in resp.content if getattr(b, "type", "") == "tool_use"), None)
        if block is None:
            raise AIError("Die KI hat keinen Plan geliefert")
        try:
            draft = Draft.model_validate(block.input)
            plan, warnings = draft_to_plan(draft, hints)
            return AIResult(plan, draft, cfg["ANTHROPIC_MODEL"], used_in, used_out, attempt, warnings)
        except (ValidationError, ValueError) as exc:
            last_error = str(exc)[:2000]
            log.info("draft rejected (attempt %s): %s", attempt, last_error)
            messages += [
                {"role": "assistant", "content": [{"type": "tool_use", "id": block.id, "name": TOOL, "input": block.input}]},
                {"role": "user", "content": [{"type": "tool_result", "tool_use_id": block.id, "is_error": True,
                                              "content": f"The plan is invalid: {last_error}\nFix it and call the tool again."}]},
            ]
    raise AIError(f"Die KI-Antwort war zweimal ungültig: {last_error[:300]}")


# ---------- draft → plan, deterministic ----------

def _edges(poly: list[Point]):
    return list(zip(poly, poly[1:] + poly[:1]))


def _project(p: Point, a: Point, b: Point) -> tuple[float, float, float]:
    """(distance to segment, parameter t along it in metres, segment length)."""
    dx, dz = b[0] - a[0], b[1] - a[1]
    L = math.hypot(dx, dz) or 1e-9
    t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L
    tc = max(0.0, min(L, t))
    q = (a[0] + dx / L * tc, a[1] + dz / L * tc)
    return math.hypot(p[0] - q[0], p[1] - q[1]), t, L


def place_door(rooms: dict[str, Room], d: DraftDoor, n: int, wall: float) -> Door | None:
    room = rooms.get(d.opens_into) or next((rooms[r] for r in d.rooms if r in rooms), None)
    if room is None:
        return None
    w = max(0.6, min(1.4, d.width))
    best = min(_edges(room.poly), key=lambda e: _project(d.at, *e)[0])
    a, b = best
    dist, t, L = _project(d.at, a, b)
    if dist > 0.8 or L < w * 0.9:
        return None
    t = max(w / 2 + 0.02, min(L - w / 2 - 0.02, t)) if L > w + 0.04 else L / 2
    ux, uz = (b[0] - a[0]) / L, (b[1] - a[1]) / L
    hinge = (a[0] + ux * (t - w / 2), a[1] + uz * (t - w / 2))
    closed = math.degrees(math.atan2(uz, ux))
    # The leaf swings into `room`: pick the 90° rotation whose leaf ends up inside it.
    from .schema import point_in_poly

    sign = 1 if point_in_poly((hinge[0] - uz * 0.4 + ux * 0.1, hinge[1] + ux * 0.4 + uz * 0.1), room.poly) else -1
    other = [r for r in d.rooms if r != room.id]
    name = rooms[other[0]].name if other and other[0] in rooms else ("Eingang" if "outside" in d.rooms else "Tür")
    return Door(id=f"d{n}", name=f"{room.name} – {name}" if other else room.name, hinge=hinge, closed=closed,
                open=closed + 88 * sign, width=w, wall=wall, glass=d.glass, exterior="outside" in d.rooms)


def draft_to_plan(draft: Draft, hints: dict) -> tuple[Plan, list[str]]:
    warnings: list[str] = []
    seen: set[str] = set()
    rooms: list[Room] = []
    for i, r in enumerate(draft.rooms):
        rid = "".join(c for c in r.id if c.isalnum() or c in "_-")[:20] or f"r{i}"
        while rid in seen:
            rid += "x"
        seen.add(rid)
        rooms.append(Room(id=rid, name=r.name[:60], type=r.type, poly=r.poly, floor=r.floor,
                          confidence=r.confidence, note=r.note[:400]))
    # Shift so the plan starts at 0/0.
    mx = min(p[0] for r in rooms for p in r.poly)
    mz = min(p[1] for r in rooms for p in r.poly)
    rooms = [r.model_copy(update={"poly": [(x - mx, z - mz) for x, z in r.poly]}) for r in rooms]
    by_id = {r.id: r for r in rooms}
    idmap = {dr.id: r.id for dr, r in zip(draft.rooms, rooms)}

    doors = []
    for i, d in enumerate(draft.doors):
        d = d.model_copy(update={"at": (d.at[0] - mx, d.at[1] - mz), "rooms": [idmap.get(x, x) for x in d.rooms],
                                 "opens_into": idmap.get(d.opens_into, d.opens_into)})
        door = place_door(by_id, d, i, 0.3 if "outside" in d.rooms else 0.12)
        if door:
            doors.append(door)
        else:
            warnings.append(f"Tür {i + 1} lag auf keiner Wand und wurde weggelassen")

    windows = []
    for wd in draft.windows:
        room = by_id.get(idmap.get(wd.room, wd.room))
        if not room:
            continue
        at = (wd.at[0] - mx, wd.at[1] - mz)
        a, b = min(_edges(room.poly), key=lambda e: _project(at, *e)[0])
        dist, t, L = _project(at, a, b)
        if dist > 0.8:
            continue
        ux, uz = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        h = min(wd.width, L - 0.1) / 2
        t = max(h, min(L - h, t))
        windows.append(Window(a=(a[0] + ux * (t - h), a[1] + uz * (t - h)), b=(a[0] + ux * (t + h), a[1] + uz * (t + h)),
                              sill=wd.sill, top=max(wd.top, wd.sill + 0.3)))

    xs = [p[0] for r in rooms for p in r.poly]
    zs = [p[1] for r in rooms for p in r.poly]
    X0, X1, Z0, Z1 = min(xs), max(xs), min(zs), max(zs)
    side_line = {"top": ((X0 - .3, Z0), (X1 + .3, Z0)), "bottom": ((X0 - .3, Z1), (X1 + .3, Z1)),
                 "left": ((X0, Z0 - .3), (X0, Z1 + .3)), "right": ((X1, Z0 - .3), (X1, Z1 + .3))}
    roof = skylights = None
    if draft.roof and draft.roof.sloped and draft.roof.eave_sides:
        sides = list(dict.fromkeys(draft.roof.eave_sides))
        roof = Roof(knee=draft.roof.knee, pitch=draft.roof.pitch, eaves=[side_line[s] for s in sides])
        skylights = []
        for s in draft.roof.skylights:
            if s.side in sides:
                off = X0 - .3 if s.side in ("top", "bottom") else Z0 - .3
                s0, s1 = sorted((s.start - (mx if s.side in ("top", "bottom") else mz), s.end - (mx if s.side in ("top", "bottom") else mz)))
                skylights.append(Skylight(eave=sides.index(s.side), s0=s0 - off, s1=s1 - off))
    fixtures = [Fixture(t=f.t, x=f.x - mx, z=f.z - mz, r=f.r, w=f.w, d=f.d,
                        h={"radiator": .6, "bathtub": .58, "shower": .05, "wc": .8, "basin": .88, "boiler": .9}[f.t],
                        y=.12 if f.t == "radiator" else 0) for f in draft.fixtures]
    plan = Plan(name=hints.get("name") or "Wohnung", height=hints.get("height") or draft.height,
                tile=hints.get("tile"), rooms=rooms, doors=doors, windows=windows, skylights=skylights or [],
                roof=roof, fixtures=fixtures, notes=(draft.questions or [])[:5])
    return plan, warnings
