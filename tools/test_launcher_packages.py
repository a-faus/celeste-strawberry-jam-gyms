"""Validate the Strawberry Jam package manifest, runtime, and six gym starts."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "public-site"
GYMS = {
    "prologue": "StrawberryJam2021/0-Gyms/0-Prologue",
    "beginner": "StrawberryJam2021/0-Gyms/1-Beginner",
    "intermediate": "StrawberryJam2021/0-Gyms/2-Intermediate",
    "advanced": "StrawberryJam2021/0-Gyms/3-Advanced",
    "expert": "StrawberryJam2021/0-Gyms/4-Expert",
    "grandmaster": "StrawberryJam2021/0-Gyms/5-Grandmaster",
}


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-zip", required=True, type=Path)
    parser.add_argument("--update-yaml", required=True, type=Path)
    args = parser.parse_args()
    import yaml

    package_manifest = json.loads((SITE / "package-manifest.json").read_text(encoding="utf-8"))
    assert set(package_manifest) == {"base", "everestRuntime", "celesteExecutable"}
    executable = package_manifest["celesteExecutable"]
    assert executable["url"] == "https://a-faus.github.io/celeste-browser/data/Celeste.exe"
    assert executable["size"] == 2573824
    assert re.fullmatch(r"[a-f0-9]{64}", executable["sha256"])

    runtime = package_manifest["everestRuntime"]
    assert runtime["id"] == "everest-framework-v1-6771"
    assert runtime["version"] == "1.6771.0"
    assert len(runtime["chunks"]) == 1
    runtime_chunk = runtime["chunks"][0]
    runtime_archive = SITE / runtime_chunk["url"].removeprefix("./")
    assert runtime_archive.is_file()
    assert runtime_archive.stat().st_size == runtime_chunk["size"] == runtime["bytes"]
    assert sha256_file(runtime_archive) == runtime_chunk["sha256"]
    required_runtime_files = {
        "CustomCeleste.dll", "Celeste/Everest/Celeste.Mod.mm.dll",
        "Celeste/Everest/Celeste.Mod.mm.deps.json", "Celeste/Everest/MMHOOK_Celeste.dll",
        "Celeste/Everest/MonoMod.RuntimeDetour.dll", "Celeste/Everest/MonoMod.Core.dll",
        "Celeste/Everest/LICENSE.txt", "FNA.dll", "Microsoft.Xna.Framework.dll",
    }
    runtime_names: list[str] = []
    with gzip.open(runtime_archive, "rb") as compressed, tarfile.open(fileobj=compressed, mode="r|") as archive:
        for member in archive:
            name = member.name.removeprefix("./")
            path = PurePosixPath(name)
            assert member.isfile() and not path.is_absolute() and ".." not in path.parts
            assert not {part.lower() for part in path.parts}.intersection({"saves", "cache", "logs", "backups", ".git"})
            assert not name.lower().endswith((".celeste", ".pdb", ".log", ".sum", ".check"))
            runtime_names.append(name)
            if name == "Celeste/Everest/Celeste.Mod.mm.dll":
                assert sha256_bytes(archive.extractfile(member).read()) == runtime["assemblySha256"]
            elif name == "Celeste/Everest/MMHOOK_Celeste.dll":
                assert sha256_bytes(archive.extractfile(member).read()) == runtime["hookSha256"]
    assert len(runtime_names) == runtime["files"] == len(set(runtime_names))
    assert required_runtime_files.issubset(runtime_names)
    assert (SITE / "assets" / "xxh64.worker-h-Uzlk9U.js").is_file()

    with zipfile.ZipFile(args.source_zip) as source:
        official_mod = yaml.safe_load(source.read("everest.yaml"))[0]
        official_names = {name.casefold() for name in source.namelist()}
        for gym_sid in GYMS.values():
            _, _, gym_path = gym_sid.partition("/")
            assert f"Maps/{gym_sid}.bin".casefold() in official_names

    update_catalog = yaml.safe_load(args.update_yaml.read_text(encoding="utf-8"))
    mod_manifest = json.loads((SITE / "strawberry-package-manifest.json").read_text(encoding="utf-8"))
    packages = mod_manifest["requiredMods"]
    assert packages[0]["name"] == official_mod["Name"] == "StrawberryJam2021"
    assert packages[0]["version"] == official_mod["Version"]
    assert len(packages) == len(official_mod["Dependencies"])  # Main pack plus all non-Everest dependencies.
    assert mod_manifest["requiredModCount"] == len(packages) + 1  # Selected direct-start module.
    assert not any(item["name"].casefold() == "everest" for item in packages)
    assert not any(item["name"].casefold() in {"speedruntool", "celestetas"} for item in packages)
    assert len({item["file"].casefold() for item in packages}) == len(packages)

    expected_dependencies = [(item["Name"], str(item["Version"])) for item in official_mod["Dependencies"] if item["Name"].casefold() != "everest"]
    actual_dependencies = [(item["name"], item["minimumVersion"]) for item in packages[1:]]
    assert actual_dependencies == expected_dependencies
    for item in packages:
        update = update_catalog[item["name"]]
        assert item["url"] == update["URL"] and "/mmdl/" in item["url"]
        assert re.match(r"https://filecache\d+\.gamebanana\.com/", item["downloadUrl"])
        assert item["version"] == str(update["Version"])
        assert item["size"] == int(update["Size"])
        assert item["xxHash"] == update["xxHash"][0].lower()
        assert re.fullmatch(r"[0-9a-f]{16}", item["xxHash"])
        assert item["version"] == item["minimumVersion"] or tuple(map(int, re.findall(r"\d+", item["version"]))) >= tuple(map(int, re.findall(r"\d+", item["minimumVersion"])))

    assert set(mod_manifest["gyms"]) == set(GYMS)
    for key, sid in GYMS.items():
        gym = mod_manifest["gyms"][key]
        assert gym["sid"] == sid
        module = gym["module"]
        module_path = SITE / module["url"].removeprefix("./")
        assert module["file"] == "MapAutoStart.zip"
        assert module_path.is_file() and module_path.stat().st_size == module["size"]
        assert sha256_file(module_path) == module["sha256"]
        with zipfile.ZipFile(module_path) as archive:
            assert set(archive.namelist()) == {"everest.yaml", "PublicMapLauncher.dll"}
            assert b"Name: PublicMapLauncher" in archive.read("everest.yaml")
            assert sid.encode("utf-16le") in archive.read("PublicMapLauncher.dll")
            assert b"InitializeDebugMode" in archive.read("PublicMapLauncher.dll")

    boot = (SITE / "public-boot.mjs").read_text(encoding="utf-8")
    assert "public-celeste-ranked-v1" in boot
    assert "const MODE = 'strawberry-jam'" in boot
    assert "const MOD_MANIFEST_URL" in boot
    assert "await xxHashHex(bytes)" in boot
    assert "await removeObsoleteMods(modsFolder, mods)" in boot
    assert "await installOfficialMod(modsFolder, legacyMods, mods[i], i, mods.length)" in boot
    assert "const fetchUrl = pkg.downloadUrl || pkg.url" in boot
    assert "Strawberry Jam" in boot
    saves = (SITE / "shared-saves.mjs").read_text(encoding="utf-8")
    assert "strawberry-jam" in saves
    for key in GYMS:
        assert f"gym={key}" in (SITE / "index.html").read_text(encoding="utf-8")
    assert "gamebanana.com/mods/424541" in (SITE / "index.html").read_text(encoding="utf-8")
    assert "Strawberry Jam" in (SITE / "credits.html").read_text(encoding="utf-8")
    print(f"PASS: {len(packages)} official archives, 6 direct gym modules, Everest {runtime['version']}.")
    print(f"Official mod download size: {sum(item['size'] for item in packages):,} bytes.")


if __name__ == "__main__":
    main()
