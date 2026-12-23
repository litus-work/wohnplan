"""The floor plan contract shared by the API, the AI step and the 3D viewer.

Coordinates are metres on the floor: x to the right, z downwards on the plan
(the same axes the viewer uses). A plan is stored as JSON on the project, so the
schema is validated here once and the frontend can trust it.
"""
from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Point = tuple[float, float]
RoomType = Literal["living", "bedroom", "kitchen", "bath", "hall", "other"]
SNAP = 0.01  # 1 cm


def _r(v: float) -> float:
    return round(round(v / SNAP) * SNAP, 3)


def area(poly: list[Point]) -> float:
    """Signed area (shoelace). Positive for counter-clockwise in x/z."""
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1])) / 2


def _segments_cross(p1: Point, p2: Point, p3: Point, p4: Point) -> bool:
    def orient(a: Point, b: Point, c: Point) -> float:
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    d1, d2 = orient(p3, p4, p1), orient(p3, p4, p2)
    d3, d4 = orient(p1, p2, p3), orient(p1, p2, p4)
    return d1 * d2 < -1e-12 and d3 * d4 < -1e-12


def is_simple(poly: list[Point]) -> bool:
    n = len(poly)
    edges = [(poly[i], poly[(i + 1) % n]) for i in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            if abs(i - j) in (1, n - 1):
                continue
            if _segments_cross(*edges[i], *edges[j]):
                return False
    return True


def point_in_poly(p: Point, poly: list[Point]) -> bool:
    inside = False
    x, z = p
    for (ax, az), (bx, bz) in zip(poly, poly[-1:] + poly[:-1]):
        if (az > z) != (bz > z) and x < (bx - ax) * (z - az) / (bz - az) + ax:
            inside = not inside
    return inside


class _M(BaseModel):
    model_config = ConfigDict(extra="ignore")


class Room(_M):
    id: str = Field(min_length=1, max_length=24, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=1, max_length=60)
    type: RoomType = "other"
    poly: list[Point] = Field(min_length=3, max_length=64)
    floor: Literal["vinyl", "tile", "wood"] = "vinyl"
    note: str = Field(default="", max_length=400)
    confidence: float = Field(default=1.0, ge=0, le=1)

    @field_validator("poly")
    @classmethod
    def clean_poly(cls, poly: list[Point]) -> list[Point]:
        pts: list[Point] = []
        for x, z in poly:
            if not (math.isfinite(x) and math.isfinite(z)) or abs(x) > 200 or abs(z) > 200:
                raise ValueError("Koordinaten außerhalb von ±200 m")
            q = (_r(x), _r(z))
            if not pts or q != pts[-1]:
                pts.append(q)
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        if len(pts) < 3:
            raise ValueError("Ein Raum braucht mindestens drei verschiedene Ecken")
        if not is_simple(pts):
            raise ValueError("Raumumriss schneidet sich selbst")
        if abs(area(pts)) < 0.5:
            raise ValueError("Raum ist kleiner als 0,5 m²")
        if area(pts) < 0:
            pts.reverse()
        return pts


class Door(_M):
    id: str = Field(min_length=1, max_length=24, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(default="Tür", max_length=60)
    hinge: Point
    closed: float = Field(description="Winkel des geschlossenen Türblatts in Grad (0 = +x, 90 = +z)")
    open: float = Field(description="Winkel des geöffneten Türblatts in Grad")
    width: float = Field(default=0.86, ge=0.5, le=1.6)
    wall: float = Field(default=0.12, ge=0.04, le=0.6)
    glass: bool = False
    exterior: bool = False

    @field_validator("hinge")
    @classmethod
    def snap_hinge(cls, p: Point) -> Point:
        return (_r(p[0]), _r(p[1]))


class Window(_M):
    a: Point
    b: Point
    sill: float = Field(default=0.9, ge=0, le=2.5)
    top: float = Field(default=2.1, ge=0.3, le=3.5)

    @model_validator(mode="after")
    def check(self) -> "Window":
        if self.top <= self.sill:
            raise ValueError("Fensteroberkante muss über der Brüstung liegen")
        return self


class Skylight(_M):
    eave: int = Field(ge=0, description="Index der Traufkante in roof.eaves")
    s0: float
    s1: float
    h0: float = Field(default=0.95, ge=0)
    h1: float = Field(default=2.0, ge=0)


class Roof(_M):
    """Sloped ceiling: height grows from `knee` at each eave line with `pitch` degrees,
    capped by the flat ceiling height of the plan."""

    knee: float = Field(default=1.0, ge=0.2, le=3)
    pitch: float = Field(default=45, ge=10, le=70)
    eaves: list[tuple[Point, Point]] = Field(default_factory=list, max_length=8)


class Fixture(_M):
    """Built-in things (radiators, bath tub, WC …) that furniture must not overlap."""

    t: str = Field(max_length=24)
    x: float
    z: float
    r: float = 0
    w: float = Field(gt=0, le=6)
    d: float = Field(gt=0, le=6)
    h: float = Field(gt=0, le=3)
    y: float = Field(default=0, ge=0, le=3)


class Plan(_M):
    version: Literal[1] = 1
    name: str = Field(default="Wohnung", max_length=80)
    height: float = Field(default=2.5, ge=1.8, le=5)
    tile: float | None = Field(default=None, ge=0.1, le=1.5, description="Kantenlänge der Bodenfliese (Maßstab)")
    rooms: list[Room] = Field(min_length=1, max_length=40)
    doors: list[Door] = Field(default_factory=list, max_length=60)
    windows: list[Window] = Field(default_factory=list, max_length=60)
    skylights: list[Skylight] = Field(default_factory=list, max_length=30)
    roof: Roof | None = None
    fixtures: list[Fixture] = Field(default_factory=list, max_length=80)
    notes: list[str] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def check_plan(self) -> "Plan":
        ids = [r.id for r in self.rooms]
        if len(set(ids)) != len(ids):
            raise ValueError("Raum-IDs müssen eindeutig sein")
        dids = [d.id for d in self.doors]
        if len(set(dids)) != len(dids):
            raise ValueError("Tür-IDs müssen eindeutig sein")
        n = len(self.roof.eaves) if self.roof else 0
        for s in self.skylights:
            if s.eave >= n:
                raise ValueError("Dachfenster verweist auf eine fehlende Traufkante")
        # Rooms must not overlap each other (a vertex strictly inside another room).
        for i, a in enumerate(self.rooms):
            for b in self.rooms[i + 1 :]:
                if any(point_in_poly(p, b.poly) and _depth(p, b.poly) > 0.05 for p in a.poly) or any(
                    point_in_poly(p, a.poly) and _depth(p, a.poly) > 0.05 for p in b.poly
                ):
                    raise ValueError(f"Räume {a.name} und {b.name} überlappen sich")
        return self

    def room_area(self) -> dict[str, float]:
        return {r.id: round(abs(area(r.poly)), 2) for r in self.rooms}


def _seg_dist(p: Point, a: Point, b: Point) -> float:
    ax, az = a
    bx, bz = b
    dx, dz = bx - ax, bz - az
    t = max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz or 1)))
    return math.hypot(p[0] - ax - dx * t, p[1] - az - dz * t)


def _depth(p: Point, poly: list[Point]) -> float:
    return min(_seg_dist(p, a, b) for a, b in zip(poly, poly[1:] + poly[:1]))


def plan_json_schema() -> dict:
    """JSON schema handed to Claude as the tool input schema."""
    return Plan.model_json_schema()
