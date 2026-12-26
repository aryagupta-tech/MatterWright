"""Helpers shared by generation and verification. No design logic lives here."""
from __future__ import annotations

import csv
import hashlib
import json
import os
import re
import subprocess
import unicodedata
from pathlib import Path
from typing import Any

from mw_engine import EngineError

SYSTEM_SYMBOLS = Path("/usr/share/kicad/symbols")
SYSTEM_FOOTPRINTS = Path("/usr/share/kicad/footprints")
CUSTOM_LIB = Path(os.environ.get("MW_EDA_LIB") or Path(__file__).resolve().parent.parent / "lib")

NET_NAME = re.compile(r"^[A-Za-z0-9_+\-.]{1,40}$")
REF = re.compile(r"^[A-Z]+[0-9]+$")
PIN = re.compile(r"^[A-Za-z0-9_+\-]{1,16}$")
LIB_ID = re.compile(r"^([A-Za-z0-9_.\-]+):([A-Za-z0-9_.,+\-]+)$")


def clean(text: Any, limit: int = 80) -> str:
    """Make untrusted text safe to show inside KiCad files.

    Control characters go; braces become parentheses because KiCad expands
    ${VAR}, ~{overbar} and similar markup inside any text it draws.
    """
    s = unicodedata.normalize("NFC", str(text))
    s = "".join(" " if c in "\r\n\t" else c for c in s if c in "\r\n\t" or unicodedata.category(c)[0] != "C")
    s = s.replace("{", "(").replace("}", ")")
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def quote(text: str) -> str:
    """KiCad S-expression string literal."""
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n").replace("\r", "") + '"'


def slug(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:40].strip("-")
    return s or "board"


def csv_cell(value: Any) -> str:
    """Stop spreadsheet programs from running a cell as a formula."""
    s = clean(value, 200)
    return "'" + s if s[:1] in ("=", "+", "-", "@") else s


def write_csv(path: Path, header: list[str], rows: list[list[Any]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(header)
        w.writerows([[csv_cell(c) if isinstance(c, str) else c for c in r] for r in rows])


def digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def footprint_dir(lib: str) -> Path | None:
    for d in [*sorted(CUSTOM_LIB.rglob(f"{lib}.pretty")), SYSTEM_FOOTPRINTS / f"{lib}.pretty"]:
        if d.is_dir():
            return d
    return None


def symbol_file(lib: str) -> Path | None:
    for f in [*sorted(CUSTOM_LIB.rglob(f"{lib}.kicad_sym")), SYSTEM_SYMBOLS / f"{lib}.kicad_sym"]:
        if f.is_file():
            return f
    return None


def split_lib_id(lib_id: str, what: str, part_id: str) -> tuple[str, str]:
    m = LIB_ID.match(lib_id or "")
    if not m:
        raise EngineError("bad_library_id", f"Part {part_id} has an invalid {what} '{clean(lib_id)}'. Use the form Library:Name.")
    return m[1], m[2]


def check_design(d: dict[str, Any]) -> None:
    """Structural preconditions, with messages that say what to change."""
    refs: set[str] = set()
    for c in d["components"]:
        if not REF.match(c["ref"]):
            raise EngineError("bad_ref", f"'{clean(c['ref'])}' is not a usable reference. Use capital letters followed by a number, such as SW1.")
        if c["ref"] in refs:
            raise EngineError("duplicate_ref", f"{c['ref']} is used twice. Give every component its own reference.")
        refs.add(c["ref"])
        part = d["parts"].get(c["partId"])
        if part is None:
            raise EngineError("missing_part", f"{c['ref']} uses part '{clean(c['partId'])}', which is not in the design's part list. Add the part.")
        if part.get("onBoard", True) and not part.get("kicad"):
            raise EngineError("missing_library", f"Part {part['id']} has no KiCad symbol and footprint. Add them to the catalog entry.")
    seen: dict[tuple[str, str], str] = {}
    names: set[str] = set()
    for n in d["nets"]:
        if not NET_NAME.match(n["name"]):
            raise EngineError("bad_net_name", f"Net name '{clean(n['name'])}' is not usable. Use letters, digits and + - _ . only.")
        if n["name"].lower() in names:
            raise EngineError("duplicate_net", f"Net {n['name']} is defined twice. Merge the two entries.")
        names.add(n["name"].lower())
        for p in n["pins"]:
            key = (p["ref"], p["pin"])
            if p["ref"] not in refs:
                raise EngineError("unknown_ref", f"Net {n['name']} connects to {clean(p['ref'])}, which is not a component. Add it or remove the pin.")
            if not PIN.match(p["pin"]):
                raise EngineError("bad_pin", f"Net {n['name']} uses pin '{clean(p['pin'])}' on {p['ref']}, which is not a valid pin number.")
            if key in seen:
                raise EngineError("pin_conflict", f"{p['ref']} pin {p['pin']} is on both {seen[key]} and {n['name']}. Keep it on one net.")
            seen[key] = n["name"]


def on_board(d: dict[str, Any]) -> list[dict[str, Any]]:
    return [c for c in d["components"] if d["parts"][c["partId"]].get("onBoard", True)]


def kicad_env() -> dict[str, str]:
    """A private KiCad configuration that knows the system and custom libraries."""
    home = Path(os.environ.get("TMPDIR", "/tmp"))
    env = dict(os.environ, HOME=str(home), KICAD_CONFIG_HOME=str(home / "kicad"), KICAD9_SYMBOL_DIR=str(SYSTEM_SYMBOLS), KICAD9_FOOTPRINT_DIR=str(SYSTEM_FOOTPRINTS))
    marker = home / "kicad" / "ready"
    if marker.exists():
        return env
    fps = {p.stem: p for p in [*SYSTEM_FOOTPRINTS.glob("*.pretty"), *CUSTOM_LIB.rglob("*.pretty")]}
    syms = {p.stem: p for p in [*SYSTEM_SYMBOLS.glob("*.kicad_sym"), *CUSTOM_LIB.rglob("*.kicad_sym")]}
    for d in (home / "kicad", home / "kicad" / "9.0"):
        d.mkdir(parents=True, exist_ok=True)
        for name, head, libs in (("fp-lib-table", "fp_lib_table", fps), ("sym-lib-table", "sym_lib_table", syms)):
            rows = "\n".join(f'  (lib (name {quote(k)})(type "KiCad")(uri {quote(str(v))})(options "")(descr ""))' for k, v in sorted(libs.items()))
            (d / name).write_text(f"({head}\n  (version 7)\n{rows}\n)\n")
    marker.touch()
    return env


def run(args: list[str], timeout: float, cwd: Path | None = None, ok: tuple[int, ...] = (0,), code: str = "tool_failed", hint: str = "") -> str:
    try:
        p = subprocess.run(args, cwd=cwd, env=kicad_env(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout, text=True, errors="replace")
    except subprocess.TimeoutExpired as e:
        raise EngineError("tool_timeout", f"{args[0]} did not finish within {timeout:.0f} s. {hint}".strip(), str(e.stdout or "")[-3000:]) from None
    if p.returncode not in ok:
        raise EngineError(code, f"{Path(args[0]).name} stopped with exit code {p.returncode}. {hint}".strip(), p.stdout[-3000:])
    return p.stdout


def kicad_version() -> str:
    return run(["kicad-cli", "version"], 60).strip().splitlines()[-1]


def single(folder: Path, pattern: str, what: str) -> Path:
    found = sorted(folder.glob(pattern)) if folder.is_dir() else []
    if len(found) != 1:
        raise EngineError("missing_input", f"Expected one {what} in {folder.name}, found {len(found)}. Run {folder.name} first.")
    return found[0]
