"""Generate official-source manifests and six map-start modules for Strawberry Jam gyms.

The full Strawberry Jam mod archives are downloaded by the browser from their
official Everest update URLs. They are never copied into the GitHub Pages repo.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import zipfile
from pathlib import Path

GYMS = [
    ("prologue", "Prologue", "0-Prologue"),
    ("beginner", "Beginner", "1-Beginner"),
    ("intermediate", "Intermediate", "2-Intermediate"),
    ("advanced", "Advanced", "3-Advanced"),
    ("expert", "Expert", "4-Expert"),
    ("grandmaster", "Grandmaster", "5-Grandmaster"),
]


def semver(value: str) -> tuple[int, ...]:
    found = re.findall(r"\d+", str(value))
    return tuple(int(item) for item in found) if found else (0,)


def build_manifest(source_zip: Path, update_yaml: Path) -> dict:
    import yaml

    updates = yaml.safe_load(update_yaml.read_text(encoding="utf-8"))
    with zipfile.ZipFile(source_zip) as source:
        mod = yaml.safe_load(source.read("everest.yaml"))[0]
        gym_names = {name.casefold() for name in source.namelist()}
        for key, label, file_name in GYMS:
            path = f"Maps/StrawberryJam2021/0-Gyms/{file_name}.bin".casefold()
            if path not in gym_names:
                raise ValueError(f"Strawberry Jam archive is missing the {label} Gym map.")

    packages = []
    dependencies = [dict(Name=mod["Name"], Version=mod["Version"]), *mod.get("Dependencies", [])]
    for dependency in dependencies:
        name = dependency["Name"]
        required_version = str(dependency["Version"])
        if name.casefold() == "everest":
            continue
        update = updates.get(name)
        if not update:
            raise ValueError(f"The current Everest update catalog has no official package for {name}.")
        version = str(update["Version"])
        if semver(version) < semver(required_version):
            raise ValueError(f"{name} {version} is below the Strawberry Jam minimum {required_version}.")
        size = int(update["Size"])
        xxhash = update.get("xxHash", [])
        if size <= 0 or len(xxhash) != 1 or not re.fullmatch(r"[0-9a-fA-F]{16}", xxhash[0]):
            raise ValueError(f"The official package record for {name} is incomplete.")
        packages.append({
            "id": f"sj-{re.sub(r'[^a-z0-9]+', '-', name.casefold()).strip('-')}-{version}",
            "name": name,
            "file": f"{name}.zip",
            "label": name,
            "version": version,
            "minimumVersion": required_version,
            "url": update["URL"],
            "size": size,
            "xxHash": xxhash[0].lower(),
        })

    return {
        "version": "strawberry-jam-gyms-v1",
        "source": "https://gamebanana.com/mods/424541",
        "runtimeVersion": "1.6771.0",
        "requiredModCount": len(packages) + 1,
        "requiredMods": packages,
        "gyms": {},
    }


def build_launcher_modules(dotnet: Path, csproj: Path, everest_dir: Path, output: Path, manifest: dict) -> None:
    output.mkdir(parents=True, exist_ok=True)
    gyms = {}
    for key, label, folder in GYMS:
        sid = f"StrawberryJam2021/0-Gyms/{folder}"
        result = subprocess.run([
            str(dotnet), "build", str(csproj), "--configuration", "Release",
            "--no-incremental", "--no-restore", f"-p:EverestDir={everest_dir}",
            f"-p:MapSID={sid}",
        ], check=True, capture_output=True, text=True)
        dll = csproj.parent / "bin" / "Release" / "net10.0" / "PublicMapLauncher.dll"
        if not dll.is_file():
            raise FileNotFoundError(f"Map-start module build produced no DLL for {sid}.\n{result.stdout}\n{result.stderr}")
        archive_name = f"MapAutoStart-{key}.zip"
        archive_path = output / archive_name
        yaml_text = (
            "- Name: PublicMapLauncher\n"
            "  Version: 1.0.0\n"
            "  DLL: PublicMapLauncher.dll\n"
            "  Dependencies:\n"
            "    - Name: Everest\n"
            "      Version: 1.0.0\n"
        )
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            archive.writestr("everest.yaml", yaml_text)
            archive.write(dll, "PublicMapLauncher.dll")
        with zipfile.ZipFile(archive_path) as archive:
            if archive.testzip():
                raise ValueError(f"Map-start package failed ZIP validation: {archive_name}")
        module_bytes = archive_path.read_bytes()
        from hashlib import sha256
        gyms[key] = {
            "label": label,
            "sid": sid,
            "module": {
                "id": f"sj-gym-autostart-{key}-v1",
                "file": "MapAutoStart.zip",
                "label": f"{label} Gym start module",
                "url": f"./mods/{archive_name}",
                "size": len(module_bytes),
                "sha256": sha256(module_bytes).hexdigest(),
            },
        }
        print(f"Built {label} Gym start module for {sid} ({len(module_bytes):,} bytes)")
    manifest["gyms"] = gyms


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-zip", required=True, type=Path)
    parser.add_argument("--update-yaml", required=True, type=Path)
    parser.add_argument("--dotnet", required=True, type=Path)
    parser.add_argument("--launcher-project", required=True, type=Path)
    parser.add_argument("--everest-dir", required=True, type=Path)
    parser.add_argument("--public-site", required=True, type=Path)
    args = parser.parse_args()
    manifest = build_manifest(args.source_zip, args.update_yaml)
    module_dir = args.public_site / "mods"
    build_launcher_modules(args.dotnet, args.launcher_project, args.everest_dir, module_dir, manifest)
    (args.public_site / "strawberry-package-manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Official required mod archives: {len(manifest['requiredMods'])}")
    print(f"Official required mod download total: {sum(item['size'] for item in manifest['requiredMods']):,} bytes")
    print(f"Manifest: {args.public_site / 'strawberry-package-manifest.json'}")


if __name__ == "__main__":
    main()
