# Strawberry Jam Gym browser launchers

**Open the gym menu** at [a-faus.github.io/celeste-strawberry-jam-gyms](https://a-faus.github.io/celeste-strawberry-jam-gyms/).

The menu has six direct-start links for the Prologue, Beginner, Intermediate, Advanced, Expert, and Grandmaster gyms. Each link opens a separate launcher URL, installs the selected gym's launch module, and enters that gym automatically after setup.

## Required mod set

The launcher uses the official [Strawberry Jam release](https://gamebanana.com/mods/424541) and all 51 mandatory dependencies declared by its `everest.yaml`. That is 52 official mod archives including the main map pack. Optional SpeedrunTool and CelesteTAS are left out. Each archive is fetched directly from its official Everest update download when needed and checked against the catalog's xxHash64 value. The mod archives are not mirrored in this repository.

On a new browser profile, Strawberry Jam and its dependencies add about 1.2 GB of mod downloads. The shared Celeste browser data is about 868 MB and the Everest runtime is about 8 MB. Compatible launchers can reuse the Celeste data already stored in the same browser profile. Available browser storage and memory can limit this large pack, especially on lower-spec Chromebooks.

## Saves and browser use

Progress is stored locally in the same browser profile on this device and is shared with compatible a-faus launchers. Save files are never committed to this repository or uploaded by the launcher. They do not sync between devices or profiles. Keep one Celeste game tab open at a time.

No local Celeste or Steam installation is required. Use a current desktop Chrome or Edge browser with site storage, Web Locks, WebAssembly threads, and cross-origin isolation available.

## Build and checks

`tools/build_strawberry_jam.py` takes the official Strawberry Jam zip and current Everest update catalog as local inputs. It builds six small map-start modules and writes a manifest of official package URLs, versions, sizes, and hash values. The source map archive and catalog are not copied into the published site.

Run `python tools/test_launcher_packages.py --source-zip <official-zip> --update-yaml <everest-update-yaml>` to validate the mod list, direct-start modules, and Everest runtime archive. Run `node --check public-site/public-boot.mjs` to check JavaScript syntax.

GitHub Pages publishes `public-site` through `.github/workflows/pages.yml`. The shared Celeste base data comes from [a-faus/celeste-browser](https://github.com/a-faus/celeste-browser). See [credits, notices, and the complete dependency list](https://a-faus.github.io/celeste-strawberry-jam-gyms/credits.html).
