"""Facts both generators need: names, revision label, net classes, stable IDs."""
from __future__ import annotations

import uuid
from typing import Any

from ..common import clean, digest, slug

NAMESPACE = uuid.UUID("6f1d3c0e-9a55-5f0b-8f43-2f1a7c6b9d10")
FIELDS = ("MPN", "Manufacturer", "Label")


class Model:
    def __init__(self, design: dict[str, Any], params: dict[str, Any]) -> None:
        self.d = design
        self.name = clean(design["product"]["name"], 48) or "Board"
        self.slug = slug(design["product"]["name"])
        self.parts = design["parts"]
        self.comps = [c for c in design["components"] if self.parts[c["partId"]].get("onBoard", True)]
        self.pin_net = {(p["ref"], p["pin"]): n for n in design["nets"] for p in n["pins"]}
        # The label printed on the drawing and the board. It covers exactly what
        # these files are made from, so a cached file never shows a wrong label.
        electrical = {
            "product": design["product"]["name"], "components": design["components"], "nets": design["nets"],
            "parts": {k: {f: p.get(f) for f in ("pins", "kicad", "value", "mpn", "manufacturer", "onBoard")} for k, p in self.parts.items()},
        }
        given = str(params.get("revisionHash") or "")
        self.revision = clean(given, 64)[:10] if given else digest(electrical)[:10]

    def uid(self, *path: Any) -> str:
        return str(uuid.uuid5(NAMESPACE, "/".join([self.slug, *map(str, path)])))

    @property
    def root(self) -> str:
        return self.uid("sheet")

    def fields(self, c: dict[str, Any]) -> dict[str, str]:
        p = self.parts[c["partId"]]
        out = {"MPN": clean(p["mpn"]), "Manufacturer": clean(p["manufacturer"])}
        if c.get("label"):
            out["Label"] = clean(c["label"], 24)
        return out
