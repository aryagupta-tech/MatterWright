"""Triangle meshes: tessellation, welding, normals, and the STL and GLB writers. Output is byte-stable."""
from __future__ import annotations

import json
import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np


@dataclass
class Mesh:
    v: np.ndarray       # (n, 3) float64
    f: np.ndarray       # (m, 3) int64


def tessellate(shape: Any, tol: float, angle: float) -> Mesh:
    """Weld the kernel's per-face triangulations along their shared edges."""
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.BRepTools import BRepTools
    BRepTools.Clean_s(shape.wrapped, True)
    BRepMesh_IncrementalMesh(shape.wrapped, tol, False, angle, False)
    verts, tris = shape.tessellate(tol, angle)
    v = np.array([(p.x, p.y, p.z) for p in verts], dtype=np.float64)
    f = np.array(tris, dtype=np.int64).reshape(-1, 3)
    return weld(v, f)


def weld(v: np.ndarray, f: np.ndarray, grid: float = 1e-4) -> Mesh:
    key = np.round(v / grid).astype(np.int64)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first, kind="stable")        # keep the kernel's vertex order
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    f = rank[inverse.reshape(-1)][f]
    v = v[first[order]]
    keep = (f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])
    return Mesh(v, f[keep])


def volume(m: Mesh) -> float:
    a, b, c = m.v[m.f[:, 0]], m.v[m.f[:, 1]], m.v[m.f[:, 2]]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6)


def transformed(m: Mesh, t: np.ndarray) -> Mesh:
    return Mesh(m.v @ t[:3, :3].T + t[:3, 3], m.f)


def write_stl(path: Path, m: Mesh, name: str) -> None:
    p = m.v.astype("<f4")[m.f]
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]).astype(np.float64)
    length = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.divide(n, length, out=np.zeros_like(n), where=length > 0)
    rec = np.zeros(len(p), dtype=[("n", "<f4", 3), ("p", "<f4", (3, 3)), ("a", "<u2")])
    rec["n"], rec["p"] = n, p
    path.write_bytes(f"MatterWright {name}, millimetres".encode()[:80].ljust(80, b" ") + struct.pack("<I", len(p)) + rec.tobytes())


def shaded(shape: Any, tol: float, angle: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Positions, true surface normals and indices. Tangent faces shade as one; real edges stay crisp."""
    from OCP.BRep import BRep_Tool
    from OCP.BRepLib import BRepLib_ToolTriangulatedShape
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.BRepTools import BRepTools
    from OCP.TopAbs import TopAbs_Orientation
    from OCP.TopLoc import TopLoc_Location
    BRepTools.Clean_s(shape.wrapped, True)
    BRepMesh_IncrementalMesh(shape.wrapped, tol, False, angle, False)
    pos, nrm, idx, base = [], [], [], 0
    for face in shape.Faces():
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face.wrapped, loc)
        if tri is None:
            continue
        BRepLib_ToolTriangulatedShape.ComputeNormals_s(face.wrapped, tri)
        trsf, n = loc.Transformation(), tri.NbNodes()
        flip = face.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED
        for k in range(1, n + 1):
            q, d = tri.Node(k).Transformed(trsf), tri.Normal(k).Transformed(trsf)
            pos.append((q.X(), q.Y(), q.Z()))
            nrm.append((d.X(), d.Y(), d.Z()))
        for k in range(1, tri.NbTriangles() + 1):
            i, j, l = tri.Triangle(k).Get()
            idx.append((base + i - 1, base + l - 1, base + j - 1) if flip else (base + i - 1, base + j - 1, base + l - 1))
        base += n
    p, m, f = np.array(pos), np.array(nrm), np.array(idx, dtype=np.int64)
    # The kernel's normals may already include the face orientation; make each agree with its triangles.
    side = np.zeros(len(p))
    geo = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
    for c in range(3):
        np.add.at(side, f[:, c], np.einsum("ij,ij->i", geo, m[f[:, c]]))
    m[side < 0] *= -1
    return p, m, f


@dataclass
class Glb:
    """Minimal glTF 2.0 binary writer."""
    materials: list[dict[str, Any]]
    nodes: list[dict[str, Any]] = field(default_factory=list)
    meshes: list[dict[str, Any]] = field(default_factory=list)
    accessors: list[dict[str, Any]] = field(default_factory=list)
    views: list[dict[str, Any]] = field(default_factory=list)
    data: bytearray = field(default_factory=bytearray)

    def _accessor(self, a: np.ndarray, kind: str, target: int, bounds: bool = False) -> int:
        while len(self.data) % 4:
            self.data.append(0)
        self.views.append({"buffer": 0, "byteOffset": len(self.data), "byteLength": a.nbytes, "target": target})
        self.data += a.tobytes()
        acc: dict[str, Any] = {"bufferView": len(self.views) - 1, "componentType": {"f": 5126, "H": 5123, "I": 5125}[a.dtype.char], "count": len(a) if kind != "SCALAR" else a.size, "type": kind}
        if bounds:
            acc["min"], acc["max"] = [float(x) for x in a.min(0)], [float(x) for x in a.max(0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def primitive(self, pos: np.ndarray, nrm: np.ndarray, idx: np.ndarray, material: str, uv: np.ndarray | None = None) -> dict[str, Any]:
        attributes = {"POSITION": self._accessor(pos.astype("<f4"), "VEC3", 34962, True), "NORMAL": self._accessor(nrm.astype("<f4"), "VEC3", 34962)}
        if uv is not None:
            attributes["TEXCOORD_0"] = self._accessor(uv.astype("<f4"), "VEC2", 34962)
        index = idx.reshape(-1).astype("<u2" if len(pos) < 65535 else "<u4")
        return {"attributes": attributes, "indices": self._accessor(index, "SCALAR", 34963), "material": [m["name"] for m in self.materials].index(material)}

    def mesh(self, name: str, primitives: list[dict[str, Any]]) -> int:
        self.meshes.append({"name": name, "primitives": primitives})
        return len(self.meshes) - 1

    def node(self, name: str, mesh: int, translation: list[float], extras: dict[str, Any]) -> None:
        self.nodes.append({"name": name, "mesh": mesh, "translation": translation, "extras": extras})

    def write(self, path: Path, root: dict[str, Any], extras: dict[str, Any]) -> None:
        nodes = [*self.nodes, {**root, "children": list(range(len(self.nodes)))}]
        doc = {"asset": {"version": "2.0", "generator": "MatterWright", "extras": extras}, "scene": 0, "scenes": [{"nodes": [len(nodes) - 1]}], "nodes": nodes, "meshes": self.meshes,
               "materials": self.materials, "accessors": self.accessors, "bufferViews": self.views, "buffers": [{"byteLength": len(self.data)}]}
        text = json.dumps(doc, separators=(",", ":"), sort_keys=True).encode()
        text += b" " * (-len(text) % 4)
        blob = bytes(self.data) + b"\0" * (-len(self.data) % 4)
        path.write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)) + struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(blob), 0x004E4942) + blob)
