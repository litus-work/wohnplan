import math

import pytest

from plans import ai
from plans.schema import point_in_poly

from .conftest import GOOD_DRAFT, FakeClient

IMG = [ai.ImageInput("Foto 1", b"\xff\xd8\xff fake")]


def test_draft_becomes_valid_plan():
    plan, warnings = ai.draft_to_plan(ai.Draft.model_validate(GOOD_DRAFT), {"tile": 0.5})
    assert [r.id for r in plan.rooms] == ["wz", "k"]
    # moved to the origin
    assert min(x for r in plan.rooms for x, _ in r.poly) == 0
    assert min(z for r in plan.rooms for _, z in r.poly) == 0
    assert plan.tile == 0.5
    # the door that floats in mid-air is dropped with a warning
    assert len(plan.doors) == 2 and len(warnings) == 1
    inner = plan.doors[0]
    k = next(r for r in plan.rooms if r.id == "k")
    a = math.radians(inner.open)
    tip = (inner.hinge[0] + math.cos(a) * 0.5, inner.hinge[1] + math.sin(a) * 0.5)
    assert point_in_poly(tip, k.poly), "door leaf must swing into the room named in opens_into"
    assert plan.doors[1].exterior and plan.doors[1].wall == 0.3
    assert plan.roof and plan.roof.eaves[0][0][1] == 0  # top side
    assert plan.skylights[0].s1 - plan.skylights[0].s0 == pytest.approx(0.8)
    assert plan.windows[0].a[0] == 0 and plan.fixtures[0].h == 0.6
    assert plan.notes == ["Bitte Länge der Küche messen."]


def test_invalid_answer_is_sent_back_once_and_corrected():
    bad = {**GOOD_DRAFT, "rooms": [GOOD_DRAFT["rooms"][0], {**GOOD_DRAFT["rooms"][1], "poly": [[11, 11], [13, 11], [13, 13], [11, 13]]}]}
    fake = FakeClient(bad, GOOD_DRAFT)
    res = ai.call_claude(IMG, {}, client=fake)
    assert res.attempts == 2 and res.input_tokens == 2000
    retry = fake.calls[1]["messages"][-1]["content"][0]
    assert retry["type"] == "tool_result" and retry["is_error"] and "überlappen" in retry["content"]
    first = fake.calls[0]
    assert first["tool_choice"] == {"type": "tool", "name": "submit_floor_plan"}
    assert first["messages"][0]["content"][1]["type"] == "image"


def test_gives_up_after_two_invalid_answers():
    broken = {**GOOD_DRAFT, "rooms": []}
    with pytest.raises(ai.AIError, match="zweimal"):
        ai.call_claude(IMG, {}, client=FakeClient(broken, broken))


def test_hints_are_passed_as_text():
    t = ai.hints_text({"tile": 0.5, "height": 2.52, "rooms": 3, "notes": "Dachgeschoss"})
    assert "50 × 50 cm" in t and "2.52" in t and "3 rooms" in t and "Dachgeschoss" in t
