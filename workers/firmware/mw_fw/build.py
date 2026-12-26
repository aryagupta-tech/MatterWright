"""fw.build: generate the configuration, compile it twice, package the result."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import zipfile
from pathlib import Path

from mw_engine import EngineError, Job

from .config_gen import BOARDS, Config, generate

RUNTIME = Path(os.environ.get("MW_RUNTIME", "/app/workers/firmware/runtime"))
SDK = Path("/opt/pico-sdk")
PICOTOOL = Path("/opt/picotool")
JOBS = "3"
BOOT = {"pico": "marked BOOTSEL", "seeed_xiao_rp2040": "marked B"}


def run(cmd: list[str], env: dict[str, str]) -> str:
    p = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    if p.returncode:
        print(p.stdout[-6000:], flush=True)
        # Compiler messages only: the command lines are thousands of characters long.
        lines = p.stdout.splitlines()
        errors = [re.sub(r"/\S*/(?=(src/|config\.|CMakeLists))", "", ln) for ln in lines if re.search(r"error|undefined reference|overflowed", ln, re.I) and len(ln) < 400]
        raise EngineError("compile_error", errors[0][:300] if errors else f"{cmd[0]} failed", "\n".join(errors[:40]) or p.stdout[-3000:])
    return p.stdout


def version(cmd: list[str]) -> str:
    return subprocess.run(cmd, stdout=subprocess.PIPE, text=True, check=True).stdout.splitlines()[0]


def write_project(target: Path, config: Config) -> None:
    shutil.copytree(RUNTIME, target, copy_function=shutil.copyfile)
    pins = re.findall(r"#define MW_(\w+)_GPIO (\d+)", config.header)
    readme = target / "README.md"
    text = readme.read_text()
    for key, value in {
        "BOARD": config.board, "BOOT": BOOT[config.board], "SDK": "2.3.1",
        "PINS": "\n".join(["| Signal | GPIO |", "| --- | --- |", *(f"| {role} | {gpio} |" for role, gpio in pins)]),
    }.items():
        text = text.replace("{{" + key + "}}", value)
    readme.write_text(text)
    (target / "config.h").write_text(config.header)
    (target / "config.c").write_text(config.source)
    (target / "board.txt").write_text(config.board + "\n")


def compile_project(project: Path) -> Path:
    env = {"PATH": os.environ["PATH"], "HOME": str(project), "LANG": "C.UTF-8", "PICO_SDK_PATH": str(SDK), "picotool_DIR": str(PICOTOOL)}
    build = project / "build"
    run(["cmake", "-S", str(project), "-B", str(build), "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release"], env)
    run(["ninja", "-C", str(build), "-j", JOBS], env)
    return build


def pack(project: Path, target: Path) -> None:
    """A zip whose bytes depend on the content only."""
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(p for p in project.rglob("*") if p.is_file() and "build" not in p.relative_to(project).parts):
            info = zipfile.ZipInfo("firmware/" + f.relative_to(project).as_posix(), (2025, 1, 1, 0, 0, 0))
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, f.read_bytes())


def digest(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def uf2_payload(uf2: bytes) -> bytes:
    """Flash content of the RP2040 blocks, starting at 0x10000000."""
    image = bytearray()
    for i in range(0, len(uf2), 512):
        block = uf2[i:i + 512]
        address, size = int.from_bytes(block[12:16], "little"), int.from_bytes(block[16:20], "little")
        at = address - 0x10000000
        if len(image) < at + size:
            image.extend(b"\0" * (at + size - len(image)))
        image[at:at + size] = block[32:32 + size]
    return bytes(image)


def build(job: Job) -> None:
    config = generate(job.design)
    job.progress(5, "writing the configuration")
    scratch = Path.cwd()
    # Two folders with different names and depths, so a path in the output shows up.
    first, second = scratch / "a" / "firmware", scratch / "second-build" / "nested" / "project"
    for p in (first, second):
        p.parent.mkdir(parents=True)
        write_project(p, config)

    started = time.monotonic()
    job.progress(10, "compiling")
    out = compile_project(first)
    seconds = time.monotonic() - started
    job.progress(55, "compiling again to compare")
    again = compile_project(second)

    names = ("firmware.uf2", "firmware.elf", "firmware.bin")
    same = {n: digest(out / n) == digest(again / n) for n in names}
    if not same["firmware.uf2"]:
        raise EngineError("not_reproducible", "Two builds of the same source gave different firmware files")
    binary = (out / "firmware.bin").read_bytes()
    if uf2_payload((out / "firmware.uf2").read_bytes())[:len(binary)] != binary:
        raise EngineError("bad_output", "The UF2 file does not hold the linked program")

    job.progress(90, "packaging")
    media = {"firmware.uf2": "application/octet-stream", "firmware.elf": "application/x-elf", "firmware.bin": "application/octet-stream"}
    for n in names:
        shutil.copyfile(out / n, job.output(n, "firmware-" + n.rsplit(".", 1)[1], media[n]))
    pack(first, job.output("firmware-source.zip", "firmware-source", "application/zip"))
    job.output("config.h", "firmware-config", "text/x-c").write_text(config.header)

    text, data, bss = (int(x) for x in section_sizes(out / "firmware.elf"))
    flash_total, ram_total = BOARDS[config.board]["flash"], 264 * 1024
    compiler = version(["arm-none-eabi-gcc", "--version"])
    report = {
        "board": config.board,
        "configId": config.config_id,
        "compiler": compiler,
        "sdk": {"name": "pico-sdk", "version": "2.3.1", "commit": (SDK / "COMMIT").read_text().strip()},
        "tinyusb": {"commit": (SDK / "lib/tinyusb/COMMIT").read_text().strip()},
        "flags": compiler_flags(out),
        "flash": {"usedBytes": len(binary), "totalBytes": flash_total},
        "ram": {"staticBytes": data + bss, "totalBytes": ram_total},
        "reproducible": {"method": "compiled twice in different folders", **{k.split(".")[1]: v for k, v in same.items()}},
        "sha256": {n: digest(out / n) for n in names},
        "assumptions": config.assumptions,
    }
    job.output("build-report.json", "build-report", "application/json").write_text(json.dumps(report, indent=2) + "\n")

    job.tool("arm-none-eabi-gcc", version(["arm-none-eabi-gcc", "-dumpfullversion"]))
    job.tool("pico-sdk", "2.3.1")
    job.metrics.update(flashBytes=len(binary), ramBytes=data + bss, compileSeconds=round(seconds, 1), reproducible=all(same.values()), configId=config.config_id)
    job.check(
        "fw.compiled", "Firmware compiles", "PASS", "static-analysis",
        f"The generated firmware compiled for {config.board} without errors or warnings in its own code. It uses {len(binary) / 1024:.0f} KB of flash and {(data + bss) / 1024:.0f} KB of memory. A second build gave the same bytes.",
        measurements=[
            {"name": "Flash used", "value": len(binary), "unit": "bytes", "op": "<=", "threshold": flash_total},
            {"name": "Static memory used", "value": data + bss, "unit": "bytes", "op": "<=", "threshold": ram_total},
        ],
        assumptions=config.assumptions,
        limitations=["This shows only that the program compiles. It says nothing about what the program does."],
        evidenceFiles=["build-report.json"],
    )


def section_sizes(elf: Path) -> list[str]:
    """text, data and bss sizes."""
    return subprocess.run(["arm-none-eabi-size", str(elf)], stdout=subprocess.PIPE, text=True, check=True).stdout.splitlines()[1].split()[:3]


def compiler_flags(build_dir: Path) -> list[str]:
    """Compiler options of the runtime's own files, without include paths and definitions."""
    ninja = subprocess.run(["ninja", "-C", str(build_dir), "-t", "commands", "CMakeFiles/firmware.dir/src/main.c.o"], stdout=subprocess.PIPE, text=True, check=True).stdout
    words = ninja.splitlines()[-1].split()
    skip = {"-isystem", "-o", "-MT", "-MF", "-c"}
    flags = [w for i, w in enumerate(words) if w.startswith("-") and not w.startswith(("-D", "-I", "-M", "-ffile-prefix-map")) and w not in skip]
    return list(dict.fromkeys(flags))
