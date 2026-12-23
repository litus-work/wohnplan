import pytest
from pydantic import ValidationError

from plans.schema import Plan, is_simple


def room(i, poly, **kw):
    return {"id": i, "name": i.upper(), "poly": poly, **kw}


SQ = [(0, 0), (4, 0), (4, 3), (0, 3)]


def test_polygon_is_cleaned_snapped_and_oriented():
    p = Plan(rooms=[room("a", [(0, 0), (0, 3.004), (4, 3), (4, 0), (0, 0)])])
    poly = p.rooms[0].poly
    assert (0, 0) in poly and len(poly) == 4  # closing duplicate removed
    assert (0, 3.0) in poly  # snapped to 1 cm
    assert p.room_area()["a"] == 12.0


def test_self_intersecting_room_is_rejected():
    assert not is_simple([(0, 0), (2, 2), (2, 0), (0, 2)])
    with pytest.raises(ValidationError, match="schneidet sich"):
        Plan(rooms=[room("a", [(0, 0), (2, 2), (2, 0), (0, 2)])])


def test_overlapping_rooms_are_rejected_but_touching_rooms_are_fine():
    Plan(rooms=[room("a", SQ), room("b", [(4.12, 0), (7, 0), (7, 3), (4.12, 3)])])
    with pytest.raises(ValidationError, match="überlappen"):
        Plan(rooms=[room("a", SQ), room("b", [(2, 1), (6, 1), (6, 2), (2, 2)])])


def test_tiny_room_and_bad_ids():
    with pytest.raises(ValidationError):
        Plan(rooms=[room("a", [(0, 0), (0.5, 0), (0.5, 0.5)])])
    with pytest.raises(ValidationError):
        Plan(rooms=[room("a b", SQ)])
    with pytest.raises(ValidationError, match="eindeutig"):
        Plan(rooms=[room("a", SQ), room("a", [(5, 0), (8, 0), (8, 3), (5, 3)])])


def test_skylight_needs_existing_eave():
    with pytest.raises(ValidationError, match="Traufkante"):
        Plan(rooms=[room("a", SQ)], skylights=[{"eave": 0, "s0": 1, "s1": 2}])
    Plan(rooms=[room("a", SQ)], roof={"eaves": [((0, 0), (4, 0))]}, skylights=[{"eave": 0, "s0": 1, "s1": 2}])


def test_window_top_above_sill():
    with pytest.raises(ValidationError):
        Plan(rooms=[room("a", SQ)], windows=[{"a": (0, 1), "b": (0, 2), "sill": 1.5, "top": 1.2}])
