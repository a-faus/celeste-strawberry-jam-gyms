"""Build the browser-compatible Everest 1.6696.0 runtime package.

The archive keeps Webleste's browser-specific runtime dependencies and overlays
the official Everest stable runtime. Its CustomCeleste assembly is only the
clean bootstrap placeholder; the browser patcher replaces it from Celeste.exe
after the obsolete Celeste.dll is safely backed up.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "public-site"
PACKAGE_ID = "everest-framework-v1-6771"
EVEREST_VERSION = "1.6771.0"


def clean_name(raw: str) -> str:
    name = raw.replace("\\", "/")
    while name.startswith("./"):
        name = name[2:]
    path = PurePosixPath(name)
    if not name or path.is_absolute() or ".." in path.parts or "\\" in raw:
        raise ValueError(f"Unsafe archive path: {raw!r}")
    return name


def private(name: str) -> bool:
    path = PurePosixPath(name)
    parts = {part.lower() for part in path.parts}
    return bool(
        parts.intersection({"saves", "cache", "logs", "backups", ".git"})
        or name.lower().endswith((".celeste", ".pdb", ".log", ".sum", ".check"))
        or any(part.startswith(".personal") or "repairbackups" in part for part in parts)
    )


def include_browser_runtime(name: str) -> bool:
    path = PurePosixPath(name)
    return (
        name.startswith("Celeste/Everest/")
        and len(path.parts) == 3
        and path.suffix.lower() in {".dll", ".json", ".xml", ".yaml", ".png"}
    ) or name in {"FNA.dll", "Microsoft.Xna.Framework.dll"}


def add_bytes(dest: tarfile.TarFile, name: str, data: bytes) -> None:
    if private(name):
        raise ValueError(f"Private file rejected: {name}")
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    dest.addfile(info, io.BytesIO(data))


def read_base_bootstrap(base_chunk: Path) -> bytes:
    # The public base package's clean CustomCeleste is a bootstrap placeholder;
    # public-boot replaces it from Celeste.exe before the game starts.
    with tarfile.open(base_chunk, mode="r|gz") as source:
        for member in source:
            if clean_name(member.name) == "CustomCeleste.dll":
                stream = source.extractfile(member)
                if stream is None:
                    raise ValueError("Could not read the base package bootstrap assembly.")
                return stream.read()
    raise ValueError("The first base-game chunk does not contain CustomCeleste.dll")


def build(archive: Path, browser_runtime: Path, base_chunk: Path) -> dict:
    output = SITE / "data" / "everest-framework.tar.gz"
    output.parent.mkdir(parents=True, exist_ok=True)
    selected: dict[str, bytes] = {}
    included: list[str] = []

    with (
        output.open("wb") as raw,
        gzip.GzipFile(filename="", fileobj=raw, mode="wb", compresslevel=6, mtime=0) as compressed,
        tarfile.open(fileobj=compressed, mode="w|", format=tarfile.USTAR_FORMAT) as dest,
    ):
        # Reuse only browser runtime support files; the source package's mod
        # archives are excluded by this strict allowlist.
        with tarfile.open(browser_runtime, mode="r:*") as source:
            for member in source:
                name = clean_name(member.name)
                if not member.isfile() or private(name) or not include_browser_runtime(name):
                    continue
                stream = source.extractfile(member)
                if stream is None:
                    raise ValueError(f"Could not read browser runtime file: {name}")
                selected[name] = stream.read()

        with zipfile.ZipFile(archive) as source:
            for member in source.infolist():
                name = clean_name(member.filename)
                if member.is_dir() or private(name):
                    continue

                parts = PurePosixPath(name).parts
                target = None
                if len(parts) == 2 and parts[0] == "main" and parts[1].lower().endswith(".dll"):
                    if parts[1] != "MiniInstaller.dll":
                        target = f"Celeste/Everest/{parts[1]}"
                elif name == "main/Celeste.Mod.mm.deps.json":
                    target = "Celeste/Everest/Celeste.Mod.mm.deps.json"
                elif name == "main/EverestSplash/EverestSplash.dll":
                    target = "Celeste/Everest/EverestSplash/EverestSplash.dll"
                if target is not None:
                    selected[target] = source.read(member)

        selected["Celeste/Everest/LICENSE.txt"] = (SITE / "EVEREST-LICENSE.txt").read_bytes()
        selected["CustomCeleste.dll"] = read_base_bootstrap(base_chunk)
        required = {
            "CustomCeleste.dll",
            "Celeste/Everest/Celeste.Mod.mm.dll",
            "Celeste/Everest/Celeste.Mod.mm.deps.json",
            "Celeste/Everest/MMHOOK_Celeste.dll",
            "Celeste/Everest/MonoMod.RuntimeDetour.dll",
            "Celeste/Everest/MonoMod.Core.dll",
            "Celeste/Everest/EverestSplash/EverestSplash.dll",
            "Celeste/Everest/LICENSE.txt",
        }
        if not required.issubset(selected):
            raise ValueError(f"The support archive is missing required files: {sorted(required - selected.keys())}")
        if any("Randomizer" in name for name in selected):
            raise ValueError("The browser support archive must not contain Randomizer files.")
        if any(private(name) for name in selected):
            raise ValueError("The public Mauve support archive contains a private path.")
        for name, data in sorted(selected.items()):
            add_bytes(dest, name, data)
            included.append(name)

    data = output.read_bytes()
    entry = {
        "id": PACKAGE_ID,
        "version": EVEREST_VERSION,
        "assemblySha256": hashlib.sha256(selected["Celeste/Everest/Celeste.Mod.mm.dll"]).hexdigest(),
        "hookSha256": hashlib.sha256(selected["Celeste/Everest/MMHOOK_Celeste.dll"]).hexdigest(),
        "bytes": len(data),
        "files": len(included),
        "chunks": [{
            "url": "./data/everest-framework.tar.gz",
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        }],
    }
    manifest_path = SITE / "package-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["everestRuntime"] = entry
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    audit = {
        "everestVersion": EVEREST_VERSION,
        "frameworkFiles": len(included),
        "randomizerFiles": 0,
        "saveFiles": 0,
        "package": entry,
    }
    (ROOT / ".everest-runtime-audit.json").write_text(json.dumps(audit, indent=2) + "\n", encoding="utf-8")
    print(f"Built {len(included)} clean Everest runtime files ({len(data):,} compressed bytes).")
    print(f"SHA-256: {entry['chunks'][0]['sha256']}")
    return entry


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--everest-archive", required=True, type=Path)
    parser.add_argument("--browser-runtime", required=True, type=Path)
    parser.add_argument("--base-chunk", required=True, type=Path)
    args = parser.parse_args()
    build(args.everest_archive, args.browser_runtime, args.base_chunk)


if __name__ == "__main__":
    main()
