"""Import CadQuery without the packages this worker never calls.

CadQuery imports VTK, CasADi, NLopt, numba, scipy and ezdxf at module level for
viewers, constraint solvers, DXF and NURBS fitting. Together they are close to
1 GB. The worker uses none of those features, so they are replaced by stubs
that fail loudly if anything touches them at run time.
"""
from __future__ import annotations

import importlib.abc
import importlib.machinery
import sys
import types
from importlib.metadata import version

_STUBBED = ("vtkmodules", "casadi", "nlopt", "numba", "scipy", "ezdxf", "trame")
_STUBBED_OCP = ("OCP.IVtkOCC", "OCP.IVtkVTK", "OCP.IVtk", "OCP.IVtkTools")  # absent from the binding without VTK


class _Missing(type):
    def __call__(cls, *_: object, **__: object) -> object:
        raise RuntimeError(f"{cls.__name__} is not part of the MatterWright CAD image")

    def __getattr__(cls, name: str) -> object:
        if name.startswith("__"):
            raise AttributeError(name)
        return _Missing(name, (), {})


class _Stub(types.ModuleType):
    __path__: list[str] = []

    def __getattr__(self, name: str) -> object:
        if name.startswith("__"):
            raise AttributeError(name)
        if name == "njit":  # used as a decorator while cadquery is imported
            return lambda *a, **k: a[0] if a and callable(a[0]) else (lambda f: f)
        return _Missing(name, (), {})


class _Finder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, name: str, path: object = None, target: object = None):
        if name.split(".")[0] in _STUBBED or name in _STUBBED_OCP:
            return importlib.machinery.ModuleSpec(name, self, is_package=True)
        return None

    def create_module(self, spec: importlib.machinery.ModuleSpec) -> types.ModuleType:
        return _Stub(spec.name)

    def exec_module(self, module: types.ModuleType) -> None:
        pass


sys.meta_path.append(_Finder())  # last: a really installed package wins

import cadquery as cq  # noqa: E402


def tool_versions() -> list[tuple[str, str]]:
    # The binding's version starts with the version of the OCCT release it wraps.
    return [("cadquery", version("cadquery")), ("opencascade", ".".join(version("cadquery-ocp-novtk").split(".")[:3]))]


__all__ = ["cq", "tool_versions"]
