"""The plate that keyboard switches clip into, and the posts that hold the board up under it.

The plate is flat, stands on short legs on the circuit board and prints upside
down without supports. Under every leg a post of the base meets the board, so a
key press goes straight down to the desk instead of bending a wide plate.
"""
from __future__ import annotations

from typing import Any

from .enclosure import block, cylinder, one_solid, outline, prism
from .kernel import cq
from .layout import Plan, Shape2

POST_EXTRA = 0.5        # a post is this much wider than its leg, per side
CORNER = 1.0


def _spec(p: Plan) -> dict[str, Any] | None:
    return p.mech.get("keyPlate")


def posts(p: Plan, low: float) -> list[cq.Solid]:
    """Columns from the floor of the base to the underside of the board."""
    k = _spec(p)
    return [cylinder(s["x"], -s["y"], k["legDiameterMm"] / 2 + POST_EXTRA, low, -p.t) for s in k["supports"]] if k else []


def plate(p: Plan) -> cq.Solid | None:
    k = _spec(p)
    if not k:
        return None
    z1, z0 = k["topZMm"], k["topZMm"] - k["thicknessMm"]
    sheet = prism(outline(k["x"] + k["w"] / 2, -k["y"] - k["h"] / 2, k["w"], k["h"], CORNER, z0, False), z1 - z0)
    legs = [cylinder(s["x"], -s["y"], k["legDiameterMm"] / 2, 0.0, z0 + 0.5) for s in k["supports"]]
    holes = [block(Shape2("rect", i.body.x, i.body.y, k["cutoutMm"], k["cutoutMm"]), z0 - 1, z1 + 1) for i in p.items if i.role == "keyswitch"]
    return one_solid(sheet.fuse(*legs).cut(*holes).clean(), "key plate")
