"""The case styles: which outside shape each one asks for, and how much of it a given design has room for.

Pure numbers, no geometry kernel. The ids match CASE_STYLES in packages/ir. A style only changes the skin of
the case; board, connectors, screws, the height of the top face and every opening stay where the parts put them.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

EMBED = 0.3             # how far ribs, bosses and window frames reach into the plate or wall they join
PORT_FLARE = 0.7        # depth of the sloped mouth of the cable opening
REVEAL = 3.2            # height of the base below the seam, measured at the front
TRAY_SEAM = 3.4         # seam of the two-tone tray above the board
FLUTE = 0.8             # depth of the grooves of the ribbed style


@dataclass(frozen=True)
class Style:
    edge: float                     # top edge at its largest
    round: bool                     # rolled edge or 45 degree facet
    eased: bool                     # corners ease in and out of the curve
    foot: float = 1.2               # lower edge of the top shell
    inset: float = 1.6              # base behind the face of the top shell
    base_edge: float = 1.0          # facet around the underside
    tray: bool = False
    fluted: bool = False


STYLES = {
    "soft": Style(4.5, True, True),
    "wedge": Style(3.2, True, True),
    "crisp": Style(2.2, False, False, base_edge=0.8),
    "tray": Style(3.0, True, True, foot=0.7, inset=0.0, base_edge=1.6, tray=True),
    "ribbed": Style(2.0, False, False, base_edge=0.8, fluted=True),
}


@dataclass
class Look:
    """A style resolved for one design."""
    style: Style
    edge: float         # top edge as built; 0 is a plain corner
    foot: float
    foot_round: bool
    inset: float
    base_edge: float
    eased: bool = False         # corners as built

    def inner_edge(self, w: float) -> float:
        """The same edge on the inside of a wall of thickness w, so that the plastic is w thick all the way round."""
        inner = self.edge - (w if self.style.round else w * (2 - math.sqrt(2)))
        return inner if inner > 0.05 else 0.0


def prepared(m: dict[str, Any], notes: list[str]) -> dict[str, Any]:
    """Mechanical settings with the wall this style needs. Mirrored by `caseWall` in packages/ir."""
    s = STYLES[m["style"]]
    least = m["process"]["minWallMm"] + (FLUTE if s.fluted else 0)
    if m["wallMm"] >= least - 1e-9:
        return m
    notes.append(f"Wall raised from {m['wallMm']:g} to {least:g} mm so its grooves leave the {m['process']['minWallMm']:g} mm the process needs")
    return {**m, "wallMm": round(least, 6)}


def seam_height(style: str, floor: float, plane: float, highest_low: float) -> float:
    """Where top shell and base meet. `highest_low` is the highest seam that still lets the lip pass below the board."""
    if STYLES[style].tray:
        return min(TRAY_SEAM, plane - STYLES[style].edge - 0.4)
    return min(floor + REVEAL, highest_low)


def depth_in(edge: float, rolled: bool, d: float, below: float) -> float:
    """Distance to the surface from a point d behind the wall's face and `below` under the top face."""
    plain = min(d, below)
    if rolled:
        return edge - math.hypot(edge - d, edge - below) if d < edge and below < edge else plain
    return min(plain, (below + d - edge) / math.sqrt(2)) if edge else plain


def corner_gap(r: float, board_r: float, c: float) -> float:
    """Air between a rounded board corner and the wall around it, for an inside corner of radius r and c of air
    along the sides. Mirrored by `cornerGap` in packages/ir."""
    # The eased corner, which cuts in furthest, so the size of the case does not depend on its style. The same curve as `outline` in enclosure.py, measured from the corner of the two inner walls.
    reach = 1.5 * r
    handle = (2.3431 * r - reach) / 3
    centre, best = c + board_r, c
    for k in range(1, 40):
        t = k / 40
        x = (1 - t) ** 3 * reach + 3 * (1 - t) ** 2 * t * handle
        y = 3 * (1 - t) * t ** 2 * handle + t ** 3 * reach
        if x < centre and y < centre:
            best = min(best, math.hypot(centre - x, centre - y) - board_r)
    return best


def resolve(m: dict[str, Any], *, gap: float, plane: float, floor: float, seam: float, r_out: float, margin: float,
            inside: list[tuple[float, float]], screws: list[float], tip: float, ports: list[float]) -> Look:
    """Largest edge, up to the style's own, that leaves every wall and part its room. Tried in fixed steps, so it is repeatable.

    inside: (distance to the inner wall, height) of parts. screws: distance from pilot holes to the wall's face,
    ending at height tip. ports: upper ends of the cable openings.
    """
    s, w = STYLES[m["style"]], m["wallMm"]
    need, feature = max(m["process"]["minWallMm"], 1.2), m["process"]["minFeatureMm"]
    top_of_wall = seam + s.foot + 1.0

    def look(k: float) -> Look:
        return Look(s, round(s.edge * k, 3), 0.0, False, 0.0, 0.0)

    def fits(k: float) -> bool:
        e = look(k)
        a = e.edge
        if a > margin - 0.6 or a > r_out - 0.3 or plane - a < top_of_wall:
            return False
        inner = e.inner_edge(w)
        for d, z in inside:
            if inner and depth_in(inner, s.round, d, plane - w - z) < min(gap, d, plane - w - z) - 1e-6 and depth_in(inner, s.round, d, plane - w - z) < gap + 0.05:
                return False
        if depth_in(e.edge, s.round, w - EMBED, w - EMBED) < 0.4 or any(depth_in(e.edge, s.round, d, plane - tip) < need for d in screws):
            return False
        # Over a cable opening: full strength at the wall's inner face, a printable edge at the mouth.
        drop = lambda d: 0.0 if d >= a else a - math.sqrt(a * a - (a - d) ** 2) if s.round else a - d       # noqa: E731
        return all(plane - drop(w) - z >= need and plane - drop(PORT_FLARE) - z >= feature for z in ports)

    steps = math.ceil(s.edge * 10)
    e = look(next((k / steps for k in range(steps, 2, -1) if fits(k / steps)), 0.0))
    # The top shell overhangs the base, which reads as a shadow line. The shells still meet on the rest of the wall.
    e.inset = round(min(s.inset, w - 0.8), 6)
    e.foot = round(min(s.foot, w - 0.8 if s.tray else e.inset, r_out - 0.1), 6)
    # Two eased corners are not exact offsets of each other: the wall between them is up to 6% thinner. Plain arcs where that matters.
    e.eased = s.eased and r_out >= 2 and w * 0.94 >= need
    e.foot_round = e.eased and not s.tray and w - e.foot * (1 - math.cos(math.radians(25))) >= m["process"]["minWallMm"]
    room = 2 * w - 1.5 * need if s.tray else seam - floor - 0.4
    e.base_edge = round(max(0.0, min(s.base_edge, room, (max(r_out - e.inset, 0.8) if e.inset else r_out) - 0.1)), 6)
    return e
