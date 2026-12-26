"""KiCad project file: net classes and board rules from the IR rule profile."""
from __future__ import annotations

import json

from .model import Model


def project_json(m: Model) -> str:
    r = m.d["board"]["ruleProfile"]
    g = r["design"]
    base = {
        "bus_width": 12, "clearance": g["clearanceMm"], "diff_pair_gap": 0.25, "diff_pair_via_gap": 0.25, "diff_pair_width": g["trackMm"], "line_style": 0,
        "microvia_diameter": 0.3, "microvia_drill": 0.1, "pcb_color": "rgba(0, 0, 0, 0.000)", "schematic_color": "rgba(0, 0, 0, 0.000)",
        "via_diameter": g["viaDiameterMm"], "via_drill": g["viaDrillMm"], "wire_width": 6,
    }
    supply = sorted(n["name"] for n in m.d["nets"] if n["class"] in ("power", "ground"))
    doc = {
        "board": {
            "design_settings": {
                "defaults": {"silk_line_width": 0.12, "silk_text_size_h": 1.0, "silk_text_size_v": 1.0, "silk_text_thickness": 0.15, "zones": {"min_clearance": g["clearanceMm"]}},
                "drc_exclusions": [],
                "meta": {"version": 2},
                "rules": {
                    "min_clearance": r["minClearanceMm"], "min_track_width": r["minTrackMm"], "min_via_diameter": r["minViaDiameterMm"], "min_via_annular_width": r["minAnnularMm"],
                    "min_through_hole_diameter": min(r["minHoleMm"], r["minViaDrillMm"]), "min_hole_to_hole": r["minHoleToHoleMm"], "min_copper_edge_clearance": r["minEdgeClearanceMm"],
                    "min_hole_clearance": 0.25, "min_silk_clearance": 0.0, "min_text_height": 0.8, "min_text_thickness": 0.08, "min_resolved_spokes": 2,
                    "solder_mask_to_copper_clearance": 0.0, "use_height_for_length_calcs": True,
                },
                "track_widths": [0.0, g["trackMm"], g["powerTrackMm"]],
                "via_dimensions": [{"diameter": 0.0, "drill": 0.0}, {"diameter": g["viaDiameterMm"], "drill": g["viaDrillMm"]}],
            },
            "layer_presets": [], "viewports": [],
        },
        "boards": [], "cvpcb": {"equivalence_files": []}, "libraries": {"pinned_footprint_libs": [], "pinned_symbol_libs": []},
        "meta": {"filename": f"{m.slug}.kicad_pro", "version": 3},
        "net_settings": {
            "classes": [
                {"name": "Default", "priority": 2147483647, "track_width": g["trackMm"], **base},
                {"name": "Power", "priority": 0, "track_width": g["powerTrackMm"], **base},
            ],
            "meta": {"version": 4}, "net_colors": None, "netclass_assignments": {n: ["Power"] for n in supply}, "netclass_patterns": [],
        },
        "pcbnew": {"last_paths": {}, "page_layout_descr_file": ""},
        "schematic": {"legacy_lib_dir": "", "legacy_lib_list": []},
        "sheets": [[m.root, "Root"]],
        "text_variables": {},
    }
    return json.dumps(doc, indent=2, sort_keys=True) + "\n"
