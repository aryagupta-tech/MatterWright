"""Draws the finished board as a clean SVG. Tracks and pads carry data-net and data-ref."""
from __future__ import annotations

from typing import Any
from xml.sax.saxutils import quoteattr

import pcbnew

ERR = pcbnew.FromMM(0.01)
STYLE = {"mask": "#17402f", "copper": "#2b6a4c", "pad": "#d9b45b", "silk": "#f3f1ea", "hole": "#0d1512", "edge": "#0c2a1e"}


def n(v: int) -> str:
    return f"{pcbnew.ToMM(v):.3f}".rstrip("0").rstrip(".") or "0"


def path(poly: Any) -> str:
    out = []
    for i in range(poly.OutlineCount()):
        rings = [poly.Outline(i)] + [poly.Hole(i, k) for k in range(poly.HoleCount(i))]
        for ring in rings:
            pts = [ring.CPoint(k) for k in range(ring.PointCount())]
            if pts:
                out.append("M" + "L".join(f"{n(p.x)} {n(p.y)}" for p in pts) + "Z")
    return "".join(out)


def shape(item: Any, layer: int) -> str:
    poly = pcbnew.SHAPE_POLY_SET()
    if isinstance(item, (pcbnew.PCB_TEXT, pcbnew.PCB_FIELD)):
        item.TransformTextToPolySet(poly, 0, ERR, pcbnew.ERROR_INSIDE)
    else:
        item.TransformShapeToPolygon(poly, layer, 0, ERR, pcbnew.ERROR_INSIDE)
    poly.Simplify()
    return path(poly)


def board_svg(board: Any, width: float, height: float, radius: float, back: bool, title: str) -> str:
    cu, silk, mask = (pcbnew.B_Cu, pcbnew.B_SilkS, pcbnew.B_Mask) if back else (pcbnew.F_Cu, pcbnew.F_SilkS, pcbnew.F_Mask)
    c = STYLE
    pours, tracks, vias, pads, holes, silks = [], [], [], [], [], []
    for z in board.Zones():
        if not z.GetIsRuleArea() and z.IsOnLayer(cu) and z.HasFilledPolysForLayer(cu):
            pours.append(f'<path data-net={quoteattr(z.GetNetname())} d="{path(z.GetFilledPolysList(cu))}"/>')
    for t in board.GetTracks():
        net = quoteattr(t.GetNetname())
        if t.Type() == pcbnew.PCB_VIA_T:
            p = t.GetPosition()
            vias.append(f'<circle data-net={net} cx="{n(p.x)}" cy="{n(p.y)}" r="{n(t.GetWidth(cu) // 2)}"/>')
            holes.append(f'<circle cx="{n(p.x)}" cy="{n(p.y)}" r="{n(t.GetDrillValue() // 2)}"/>')
        elif t.IsOnLayer(cu):
            a, z = t.GetStart(), t.GetEnd()
            tracks.append(f'<path data-net={net} stroke-width="{n(t.GetWidth())}" d="M{n(a.x)} {n(a.y)}L{n(z.x)} {n(z.y)}"/>')
    def draw_silk(items: Any, ref: str = "") -> None:
        for it in items:
            if it.GetLayer() == silk and (not hasattr(it, "IsVisible") or it.IsVisible()):
                d = shape(it, silk)
                if d:
                    silks.append(f'<path{" data-ref=" + quoteattr(ref) if ref else ""} d="{d}"/>')
    for fp in sorted(board.GetFootprints(), key=lambda f: f.GetReference()):
        ref = fp.GetReference()
        for pad in fp.Pads():
            if pad.IsOnLayer(cu):
                pads.append(f'<path data-ref={quoteattr(ref)} data-pin={quoteattr(pad.GetNumber())} data-net={quoteattr(pad.GetNetname())} d="{shape(pad, cu)}"/>')
            if pad.GetDrillSizeX():
                poly = pcbnew.SHAPE_POLY_SET()
                pad.TransformHoleToPolygon(poly, 0, ERR, pcbnew.ERROR_INSIDE)
                holes.append(f'<path d="{path(poly)}"/>')
        draw_silk([*fp.GraphicalItems(), *fp.GetFields()], ref)
    draw_silk(board.GetDrawings())
    flip = f' transform="translate({width:g} 0) scale(-1 1)"' if back else ""
    pad_mm = 2
    return "\n".join([
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{-pad_mm} {-pad_mm} {width + 2 * pad_mm:g} {height + 2 * pad_mm:g}" width="{width + 2 * pad_mm:g}mm" height="{height + 2 * pad_mm:g}mm" role="img" aria-label={quoteattr(title)}>',
        f'<g{flip}>',
        f'<clipPath id="outline"><rect width="{width:g}" height="{height:g}" rx="{radius:g}"/></clipPath>',
        f'<rect id="substrate" width="{width:g}" height="{height:g}" rx="{radius:g}" fill="{c["mask"]}" stroke="{c["edge"]}" stroke-width="0.2"/>',
        '<g clip-path="url(#outline)">',
        f'<g id="pour" fill="{c["copper"]}" fill-opacity="0.45" fill-rule="evenodd">', *pours, "</g>",
        f'<g id="tracks" fill="none" stroke="{c["copper"]}" stroke-linecap="round">', *tracks, "</g>",
        f'<g id="vias" fill="{c["copper"]}">', *vias, "</g>",
        f'<g id="pads" fill="{c["pad"]}">', *pads, "</g>",
        f'<g id="silkscreen" fill="{c["silk"]}" fill-rule="evenodd">', *silks, "</g>",
        f'<g id="holes" fill="{c["hole"]}">', *holes, "</g>",
        "</g>", "</g>", "</svg>", ""])
