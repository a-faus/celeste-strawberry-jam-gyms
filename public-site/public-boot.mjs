// Base data is fetched from a-faus/celeste-browser. Mod ZIPs are fetched from
// source URLs recorded in the package manifest and are not mirrored in this repo.
import {migrateSharedSaves, installSaveRouting, withSaveSession} from './shared-saves.mjs?mauve-saves-v6';

const GYMS = {
  prologue: {label:'Prologue', sid:'StrawberryJam2021/0-Gyms/0-Prologue'},
  beginner: {label:'Beginner', sid:'StrawberryJam2021/0-Gyms/1-Beginner'},
  intermediate: {label:'Intermediate', sid:'StrawberryJam2021/0-Gyms/2-Intermediate'},
  advanced: {label:'Advanced', sid:'StrawberryJam2021/0-Gyms/3-Advanced'},
  expert: {label:'Expert', sid:'StrawberryJam2021/0-Gyms/4-Expert'},
  grandmaster: {label:'Grandmaster', sid:'StrawberryJam2021/0-Gyms/5-Grandmaster'},
};
const urlParams = new URLSearchParams(location.search);
const gymKey = Object.hasOwn(GYMS, urlParams.get('gym')) ? urlParams.get('gym') : 'beginner';
const gym = GYMS[gymKey];
const MODE = 'strawberry-jam';
const NAMESPACE = 'public-celeste-ranked-v1';
const MANIFEST_URL = './package-manifest.json?strawberry-jam-runtime-v1';
const MOD_MANIFEST_URL = './strawberry-package-manifest.json?strawberry-jam-gyms-v4';
const DISPLAY_NAME = `Strawberry Jam ${gym.label} Gym`;
const status = document.querySelector('#status');
const progress = document.querySelector('#progress');
const title = document.querySelector('#title');
const retry = document.querySelector('#retry');
let phase = 'Starting Hell Gym';
retry.addEventListener('click', () => location.reload());

function fail(error) {
  title.textContent = `Could not start ${DISPLAY_NAME}`;
  status.textContent = `${phase}: ${error?.message || String(error)}`;
  status.classList.add('error');
  retry.style.display = 'inline-block';
  console.error(error);
}

export class ByteReader {
  constructor(stream) { this.reader = stream.getReader(); this.pending = new Uint8Array(); }
  async piece(limit) {
    if (!this.pending.length) {
      const {value, done} = await this.reader.read();
      if (done) throw new Error('The game download ended unexpectedly. Retry the download.');
      this.pending = value;
    }
    const part = this.pending.subarray(0, limit);
    this.pending = this.pending.subarray(part.length);
    return part;
  }
  async exact(size) {
    const result = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const part = await this.piece(size - offset);
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }
}

export async function extractTar(stream, root, fileCallback = () => {}) {
  const reader = new ByteReader(stream);
  const decoder = new TextDecoder();
  const field = bytes => decoder.decode(bytes).replace(/\0.*$/, '').trim();
  for (;;) {
    const header = await reader.exact(512);
    if (header.every(byte => byte === 0)) break;
    const prefix = field(header.subarray(345, 500));
    const name = (prefix ? `${prefix}/` : '') + field(header.subarray(0, 100));
    const parts = name.split('/');
    if (!name || parts.some(part => !part || part === '.' || part === '..' || part.includes('\\')) ||
        parts.some(part => ['saves', 'cache', 'backups'].includes(part.toLowerCase())) ||
        /\.(celeste|pdb|log|sum)$/i.test(name)) {
      throw new Error('Unsafe or personal file detected in the game package.');
    }
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
    if (checksum !== parseInt(field(header.subarray(148, 156)), 8)) throw new Error('Invalid game package header.');
    const size = parseInt(field(header.subarray(124, 136)) || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0 || ![0, 48].includes(header[156])) throw new Error('Unsupported game package entry.');
    let folder = root;
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, {create:true});
    const file = await folder.getFileHandle(parts.at(-1), {create:true});
    const writer = await file.createWritable();
    try {
      let left = size;
      while (left) { const data = await reader.piece(left); await writer.write(data); left -= data.length; }
      await writer.close();
    } catch (error) { await writer.abort().catch(() => {}); throw error; }
    if (size % 512) await reader.exact(512 - size % 512);
    fileCallback(name);
  }
  while (!(await reader.reader.read()).done) {}
}

function packageStream(pkg, update) {
  let chunkIndex = 0, current = null, offset = 0, loaded = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        if (!current || offset >= current.length) {
          if (chunkIndex >= pkg.chunks.length) { controller.close(); return; }
          const chunk = pkg.chunks[chunkIndex++];
          let lastError;
          for (let attempt = 1; attempt <= 3; attempt++) {
            phase = `Downloading Celeste data chunk ${chunkIndex} of ${pkg.chunks.length} (attempt ${attempt}/3)`;
            status.textContent = phase;
            try {
              const response = await fetch(chunk.url, {cache:'no-cache'});
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              const bytes = new Uint8Array(await response.arrayBuffer());
              if (bytes.length !== chunk.size) throw new Error(`incomplete file (${bytes.length} of ${chunk.size} bytes)`);
              const digest = await crypto.subtle.digest('SHA-256', bytes);
              const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
              if (hash !== chunk.sha256) throw new Error('SHA-256 integrity check failed');
              current = bytes;
              break;
            } catch (error) {
              lastError = error;
              if (attempt === 3) {
                throw new Error(`Could not load base-game chunk ${chunkIndex} of ${pkg.chunks.length} from ${chunk.url}: ${error?.message || String(error)}`);
              }
              await new Promise(resolve => setTimeout(resolve, 500 * attempt));
            }
          }
          offset = 0;
          loaded += current.length;
          update(loaded / pkg.bytes * 100);
        }
        const end = Math.min(offset + 65536, current.length);
        controller.enqueue(current.subarray(offset, end));
        offset = end;
      } catch (error) { controller.error(error); }
    }
  }).pipeThrough(new DecompressionStream('gzip'));
}

async function writeText(folder, name, text) {
  const file = await folder.getFileHandle(name, {create:true});
  const writer = await file.createWritable();
  await writer.write(text);
  await writer.close();
}

async function writeBytes(folder, name, bytes) {
  const file = await folder.getFileHandle(name, {create:true});
  const writer = await file.createWritable();
  try { await writer.write(bytes); await writer.close(); }
  catch (error) { await writer.abort().catch(() => {}); throw error; }
}

async function ensureCelesteExecutable(root, source) {
  try {
    if (!source?.url || !Number.isInteger(source.size) || !/^[a-f0-9]{64}$/i.test(source.sha256 || '')) {
      throw new Error('The verified Celeste executable details are missing from the package manifest.');
    }
    const file = await root.getFileHandle('Celeste.exe').then(handle => handle.getFile());
    const marker = await root.getFileHandle('.PublicCelesteAssembly-v1').then(handle => handle.getFile()).then(file => file.text());
    const digest = await hashHex(await file.arrayBuffer());
    if (file.size === source.size && digest === source.sha256.toLowerCase() && marker === digest) return;
  } catch (error) {
    if (!['NotFoundError', 'TypeMismatchError'].includes(error.name)) throw error;
  }
  phase = 'Downloading the shared Celeste executable';
  status.textContent = 'Loading the shared Celeste browser executable…';
  try {
    const response = await fetch(source.url, {cache:'no-cache'});
    if (!response.ok) throw new Error(`The shared Celeste executable download failed (HTTP ${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const digest = await hashHex(bytes);
    if (bytes.byteLength !== source.size || digest !== source.sha256.toLowerCase() || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
      throw new Error('The shared Celeste executable failed its size, format, or SHA-256 check.');
    }
    await writeBytes(root, 'Celeste.exe', bytes);
    await writeText(root, '.PublicCelesteAssembly-v1', digest);
    await root.getFileHandle('.ContentExists', {create:true});
    return;
  } catch (error) {
    phase = 'Waiting for Celeste.exe';
    status.textContent = `Automatic download failed. Select a clean Celeste.exe from your FNA Celeste installation. ${error?.message || String(error)}`;
  }
  const button = document.querySelector('#select-celeste-exe');
  const input = document.querySelector('#celeste-exe');
  if (!button || !input) throw new Error('Select a clean Celeste.exe or Celeste.dll from your FNA Celeste installation to continue.');
  button.style.display = 'inline-block';
  const selected = await new Promise((resolve, reject) => {
    input.addEventListener('change', () => resolve(input.files?.[0] || null), {once:true});
    input.addEventListener('cancel', () => reject(new Error('Celeste assembly selection was canceled. Choose the file to continue.')), {once:true});
    button.onclick = () => input.click();
  });
  button.style.display = 'none';
  input.value = '';
  if (!selected || !['celeste.exe', 'celeste.dll'].includes(selected.name.toLowerCase())) throw new Error('Choose a clean Celeste.exe or Celeste.dll from your installed FNA Celeste folder.');
  const bytes = new Uint8Array(await selected.arrayBuffer());
  if (bytes.byteLength < 1024 * 1024 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error('The selected Celeste.exe file is invalid or incomplete.');
  await writeBytes(root, 'Celeste.exe', bytes);
  await writeText(root, '.PublicCelesteAssembly-v1', await hashHex(bytes));
  await root.getFileHandle('.ContentExists', {create:true});
}

async function syncEverestLoaderAssemblies(root) {
  const celeste = await root.getDirectoryHandle('Celeste');
  const everest = await celeste.getDirectoryHandle('Everest');
  for (const name of ['Celeste.Mod.mm.dll', 'MMHOOK_Celeste.dll']) {
    const source = await everest.getFileHandle(name).then(handle => handle.getFile());
    await writeBytes(root, name, await source.arrayBuffer());
  }
}

async function hashHex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function xxHashHex(value) {
  const bytes = value instanceof ArrayBuffer
    ? value
    : value.byteOffset === 0 && value.byteLength === value.buffer.byteLength
      ? value.buffer
      : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./assets/xxh64.worker-h-Uzlk9U.js', import.meta.url));
    worker.onmessage = ({data}) => { worker.terminate(); resolve(String(data.digest).toLowerCase()); };
    worker.onerror = event => { worker.terminate(); reject(new Error(event.message || 'Could not check the official mod archive.')); };
    worker.postMessage({buf:bytes}, [bytes]);
  });
}

async function modArchiveMatches(bytes, pkg) {
  if (pkg.sha256) return await hashHex(bytes) === pkg.sha256.toLowerCase();
  if (pkg.xxHash) return await xxHashHex(bytes) === pkg.xxHash.toLowerCase();
  throw new Error(`${pkg.label} is missing its archive integrity value.`);
}

function containsAscii(bytes, value) {
  const needle = new TextEncoder().encode(value);
  outer: for (let start = 0; start <= bytes.length - needle.length; start++) {
    for (let index = 0; index < needle.length; index++) {
      if (bytes[start + index] !== needle[index]) continue outer;
    }
    return true;
  }
  return false;
}

async function backupAndRemoveLegacyCelesteDll(root) {
	let legacy;
	try { legacy = await root.getFileHandle('Celeste.dll'); }
	catch (error) { if (error.name !== 'NotFoundError') throw error; }
	if (!legacy) return;
	const file = await legacy.getFile();
	if (file.size > 0) {
		const bytes = await file.arrayBuffer();
		const hash = await hashHex(bytes);
		const backupName = `.PublicLegacyCeleste-${hash.slice(0, 16)}.dll.bak`;
		let backup;
		try { backup = await root.getFileHandle(backupName); }
		catch (error) {
			if (error.name !== 'NotFoundError') throw error;
			await writeBytes(root, backupName, bytes);
			backup = await root.getFileHandle(backupName);
		}
		const preserved = await backup.getFile();
		if (preserved.size !== file.size || await hashHex(await preserved.arrayBuffer()) !== hash) {
			throw new Error('The previous Celeste assembly could not be safely backed up. It was left untouched.');
		}
	}
	const executable = await root.getFileHandle('Celeste.exe').then(handle => handle.getFile());
	if (!executable.size) throw new Error('Celeste.exe is empty. The existing Celeste assembly was kept.');
	await root.removeEntry('Celeste.dll');
}

function prepareExecutablePatchSource() {
  const fs = globalThis.wasm?.Module?.FS;
  if (!fs?.analyzePath || !fs.unlink) throw new Error('The browser game filesystem is not ready for Everest patching.');
  if (fs.analyzePath('/libsdl/Celeste.dll').exists) fs.unlink('/libsdl/Celeste.dll');
  if (!fs.analyzePath('/libsdl/Celeste.exe').exists) throw new Error('Celeste.exe is missing from the browser game filesystem.');
}

async function verifyEverestAssembliesInOPFS(root, pkg) {
  const everest = await root.getDirectoryHandle('Celeste').then(folder => folder.getDirectoryHandle('Everest'));
  for (const folder of [everest, root]) {
    const assembly = await folder.getFileHandle('Celeste.Mod.mm.dll').then(handle => handle.getFile());
    if (await hashHex(await assembly.arrayBuffer()) !== pkg.assemblySha256) throw new Error('The installed Everest assembly failed its integrity check.');
  }
  // Webleste regenerates MMHOOK_Celeste.dll during the patch, so its hash changes after the first launch.
  for (const folder of [everest, root]) {
    const hook = await folder.getFileHandle('MMHOOK_Celeste.dll').then(handle => handle.getFile());
    if (!hook.size) throw new Error('The generated Everest hook assembly is missing.');
  }
}

async function verifyMountedModArchives(fs, mods) {
  const expected = mods.map(pkg => pkg.file).sort();
  const mounted = fs.readdir('/libsdl/Celeste/Mods').filter(name => name.toLowerCase().endsWith('.zip')).sort();
  if (JSON.stringify(mounted) !== JSON.stringify(expected)) throw new Error('The browser game did not mount exactly this launcher’s required mod archives.');
  for (const pkg of mods) {
    const path = `/libsdl/Celeste/Mods/${pkg.file}`;
    const stat = fs.stat(path);
    if (stat.size !== pkg.size) throw new Error(`${pkg.label} was mounted with the wrong size.`);
    // Large audio archives were size- and hash-checked before entering OPFS.
    // Avoid allocating a second full copy of a 300 MB bank just to repeat that hash.
    if (pkg.size <= 64 * 1024 * 1024) {
      const bytes = fs.readFile(path);
      if (bytes.byteLength !== pkg.size || !await modArchiveMatches(bytes, pkg)) throw new Error(`${pkg.label} failed its mounted archive integrity check.`);
    }
  }
}

async function installBase(root, pkg) {
  phase = 'Checking local Celeste installation';
  try {
    await root.getFileHandle(`.PublicPackage-${pkg.id}`);
    await root.getFileHandle('.ContentExists', {create:true});
    progress.value = 86;
    return;
  }
  catch (error) { if (error.name !== 'NotFoundError') throw error; }
  phase = 'Preparing Celeste base game';
  status.textContent = 'Celeste: downloading and installing the base game…';
  const stream = packageStream(pkg, percent => { progress.value = percent * 0.86; });
  let last = 0;
  await extractTar(stream, root, name => {
    if (performance.now() - last > 300) { status.textContent = `Celeste: installing ${name}`; last = performance.now(); }
  });
  await root.getFileHandle('.ContentExists', {create:true});
  await writeText(root, `.PublicPackage-${pkg.id}`, pkg.id);
}

async function installEverestRuntime(root, pkg) {
  if (!pkg?.chunks?.length) throw new Error('The browser-compatible Everest runtime package is missing.');
  const marker = `.PublicPackage-${pkg.id}`;
  let installed = false;
  try {
    const markerFile = await root.getFileHandle(marker);
    const markerValue = await markerFile.getFile().then(file => file.text());
    const celeste = await root.getDirectoryHandle('Celeste');
    const everest = await celeste.getDirectoryHandle('Everest');
		const runtimeFile = await everest.getFileHandle('Celeste.Mod.mm.dll').then(handle => handle.getFile());
		const hookFile = await everest.getFileHandle('MMHOOK_Celeste.dll').then(handle => handle.getFile());
		installed = markerValue === pkg.id && runtimeFile.size > 0 &&
			await hashHex(await runtimeFile.arrayBuffer()) === pkg.assemblySha256 && hookFile.size > 0;
  } catch (error) {
    if (!['NotFoundError', 'TypeMismatchError'].includes(error.name)) throw error;
  }
  if (installed) {
    await syncEverestLoaderAssemblies(root);
    progress.value = 92;
    return;
  }
  phase = `Installing official Everest ${pkg.version}`;
  status.textContent = `Installing official Everest ${pkg.version}…`;
  const celeste = await root.getDirectoryHandle('Celeste', {create:true});
  try { await celeste.removeEntry('Everest', {recursive:true}); }
  catch (error) { if (error.name !== 'NotFoundError') throw error; }
  const stream = packageStream(pkg, percent => { progress.value = 86 + percent * 0.06; });
  let last = 0;
  await extractTar(stream, root, name => {
    if (performance.now() - last > 300) { status.textContent = `Everest: installing ${name}`; last = performance.now(); }
  });
  await syncEverestLoaderAssemblies(root);
  await writeText(root, marker, pkg.id);
  progress.value = 92;
}

async function waitForGameReady(timeoutMs = 5 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (globalThis.__CELESTE_RUNTIME_ERROR__) {
      throw new Error(`Celeste runtime initialization failed: ${globalThis.__CELESTE_RUNTIME_ERROR__}`);
    }
    if (globalThis.gameState?.ready === true) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('The Celeste browser runtime did not finish initializing. Reload to retry.');
}

async function waitForPlayButton(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const button = [...document.querySelectorAll('button')].find(item =>
      item.textContent?.replace(/\s/g, '') === 'Play'
    );
    if (button && !button.disabled) return button;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Celeste initialized, but its Play button did not become available.');
}

async function installOfficialMod(modsFolder, legacyMods, pkg, index, count) {
  const file = await modsFolder.getFileHandle(pkg.file, {create:true});
  try {
    const current = await file.getFile();
    if (current.size === pkg.size && await modArchiveMatches(await current.arrayBuffer(), pkg)) {
      progress.value = 92 + ((index + 1) / count) * 8;
      return;
    }
  } catch {}
  // Reuse verified archives from earlier builds while moving to per-launcher storage.
  try {
    const previous = await legacyMods.getFileHandle(pkg.file, {create:false});
    const bytes = await previous.getFile().then(file => file.arrayBuffer());
    if (bytes.byteLength === pkg.size && await hashHex(bytes) === pkg.sha256) {
      const writer = await file.createWritable();
      try { await writer.write(bytes); await writer.close(); }
      catch (error) { await writer.abort().catch(() => {}); throw error; }
      progress.value = 92 + ((index + 1) / count) * 8;
      return;
    }
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
  phase = index === 0 ? `Downloading ${DISPLAY_NAME} and required helpers` : `Downloading required helper ${index} of ${count - 1}`;
  progress.value = 92 + (index / count) * 8;
  status.textContent = index === 0
    ? `Downloading the ${DISPLAY_NAME} map from its listed source…`
    : `Downloading required helper ${index} of ${count - 1}: ${pkg.label}…`;
  const fetchUrl = pkg.downloadUrl || pkg.url;
  let response;
  try { response = await fetch(fetchUrl, {cache:'no-cache'}); }
  catch (error) { throw new Error(`Could not reach the ${pkg.downloadUrl ? 'official' : 'launcher'} ${pkg.label} package at ${fetchUrl}: ${error?.message || String(error)}`); }
  if (!response.ok) throw new Error(`${pkg.label} download failed (${response.status}). Please retry.`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== pkg.size) throw new Error(`${pkg.label} download was incomplete. Please retry.`);
  const writer = await file.createWritable();
  try { await writer.write(bytes); await writer.close(); }
  catch (error) { await writer.abort().catch(() => {}); throw error; }
  if (!await modArchiveMatches(bytes, pkg)) {
    await modsFolder.removeEntry(pkg.file).catch(() => {});
    throw new Error(`${pkg.label} failed its integrity check. Please retry.`);
  }
  progress.value = 92 + ((index + 1) / count) * 8;
}

async function removeObsoleteMods(modsFolder, packages) {
  const allowList = new Set(packages.map(pkg => pkg.file));
  const entries = [];
  for await (const [name, handle] of modsFolder.entries()) entries.push([name, handle.kind]);
  for (const [name, kind] of entries) {
    if (!allowList.has(name)) await modsFolder.removeEntry(name, {recursive:kind === 'directory'});
  }
}

async function start() {
  phase = 'Checking browser requirements';
  if (!isSecureContext || !navigator.storage?.getDirectory || !globalThis.DecompressionStream) {
    throw new Error('Open this HTTPS page in an up-to-date desktop Chrome or Edge browser, outside Incognito.');
  }
  if (!crossOriginIsolated) {
    status.textContent = 'Enabling the browser features needed by the game. This page may reload once…';
    setTimeout(() => {
      if (!crossOriginIsolated) fail(new Error('The game needs service workers and cross-origin isolation. Browser or school restrictions may be blocking them.'));
    }, 15000);
    return;
  }
  const origin = await navigator.storage.getDirectory();
  phase = `Loading the ${DISPLAY_NAME} package manifest`;
  const root = await origin.getDirectoryHandle(NAMESPACE, {create:true});
  const manifestResponse = await fetch(MANIFEST_URL, {cache:'no-cache'});
  if (!manifestResponse.ok) throw new Error(`Could not load the ${DISPLAY_NAME} package manifest. Please retry.`);
  const manifest = await manifestResponse.json();
  if (!manifest.celesteExecutable?.url || !manifest.base?.chunks?.length || !manifest.everestRuntime?.chunks?.length) {
    throw new Error('The base game or verified Everest runtime package is missing.');
  }
  const modManifestResponse = await fetch(MOD_MANIFEST_URL, {cache:'no-cache'});
  if (!modManifestResponse.ok) throw new Error('Could not load the Strawberry Jam gym dependency list. Please retry.');
  const modManifest = await modManifestResponse.json();
  const selectedGym = modManifest.gyms?.[gymKey];
  const mods = [...(modManifest.requiredMods || []), selectedGym?.module].filter(Boolean);
  if (!selectedGym || mods.length !== modManifest.requiredModCount || mods.some(pkg => !pkg.file || !pkg.url || !pkg.size)) {
    throw new Error('The selected Strawberry Jam gym package list is incomplete.');
  }
  await ensureCelesteExecutable(root, manifest.celesteExecutable);
  title.textContent = `Preparing ${DISPLAY_NAME}`;
  await navigator.storage.persist?.().catch(() => false);
  phase = 'Preparing Celeste base game';
  await installBase(root, manifest.base);
  await installEverestRuntime(root, manifest.everestRuntime);
  if (!Array.isArray(modManifest.requiredMods) || !modManifest.requiredMods.length) throw new Error(`${DISPLAY_NAME} package list is incomplete.`);
  const legacyMods = await root.getDirectoryHandle('Mods', {create:true});
  phase = 'Connecting shared saves';
  status.textContent = 'Connecting the existing shared saves…';
  await migrateSharedSaves(origin);
  const modsFolder = await installSaveRouting(origin, MODE);
  await removeObsoleteMods(modsFolder, mods);
  for (let i = 0; i < mods.length; i++) await installOfficialMod(modsFolder, legacyMods, mods[i], i, mods.length);
  await writeText(root, '.PublicGameReady', `strawberry-jam-${gymKey}-ready-v1`);
  progress.value = 100;
  status.textContent = 'Starting the browser game runtime…';
  globalThis.__CELESTE_LAUNCHER_BRANDING__ = {
    name: 'Strawberry Jam',
    subtitle: `${gym.label} Gym`,
    url: 'https://github.com/a-faus/celeste-strawberry-jam-gyms',
  };
  globalThis.__CELESTE_LAUNCHER_MODE__ = MODE;
  globalThis.__CELESTE_DOTNET_URL__ = new URL('./_framework/dotnet-vanilla.js?strawberry-jam-runtime-v1', import.meta.url).href;
  await import('./assets/app-BCV-eeaS.js?strawberry-jam-gyms-v1');
  await waitForGameReady();

  const fs = globalThis.wasm?.Module?.FS;
  await verifyMountedModArchives(fs, mods);
  await verifyEverestAssembliesInOPFS(root, manifest.everestRuntime);
  // This marker must change whenever the browser patcher changes its Everest
  // integration. Earlier launchers could reuse a vanilla Webleste patch here,
  // which boots the game while silently skipping Everest and every installed map.
	const patchMarker = `.PublicPatch-${manifest.everestRuntime.id}-everest-v12`;
	await backupAndRemoveLegacyCelesteDll(root);
  prepareExecutablePatchSource();
  let patched = false;
  try {
    const markerFile = await root.getFileHandle(patchMarker);
    const markerValue = await markerFile.getFile().then(file => file.text());
    const assembly = await root.getFileHandle('CustomCeleste.dll');
    const assemblyFile = await assembly.getFile();
    const assemblyBytes = new Uint8Array(await assemblyFile.arrayBuffer());
    const everest = await root.getDirectoryHandle('Celeste').then(folder => folder.getDirectoryHandle('Everest'));
    const runtimeAssembly = await everest.getFileHandle('Celeste.Mod.mm.dll');
    const runtimeFile = await runtimeAssembly.getFile();
    const generatedHookFile = await everest.getFileHandle('MMHOOK_Celeste.dll').then(handle => handle.getFile());
    const hookBytes = new Uint8Array(await generatedHookFile.arrayBuffer());
    const expectedMarker = `${manifest.everestRuntime.id}:everest-v12:${await hashHex(assemblyBytes)}:${await hashHex(hookBytes)}`;
    patched = markerValue === expectedMarker && assemblyFile.size > 0 && generatedHookFile.size > 0 &&
      containsAscii(assemblyBytes, 'Celeste.Mod.Everest') &&
      runtimeFile.size > 0 && await hashHex(await runtimeFile.arrayBuffer()) === manifest.everestRuntime.assemblySha256;
  } catch (error) {
    if (!['NotFoundError', 'TypeMismatchError'].includes(error.name)) throw error;
  }
  if (!patched) {
    phase = 'Restoring the original Celeste assembly';
    status.textContent = 'Restoring the original game assembly if needed…';
    phase = 'Patching Celeste for the installed Everest version';
    status.textContent = `Applying the browser compatibility patch with Everest ${manifest.everestRuntime.version}…`;
    const patcher = globalThis.wasm?.exports?.Patcher;
    if (typeof patcher?.PatchCeleste !== 'function') {
      throw new Error('The Webleste patcher was not available after runtime initialization.');
    }
    const success = await patcher.PatchCeleste(true);
    if (!success) {
      throw new Error(`Webleste could not patch this Celeste file with Everest ${manifest.everestRuntime.version}. Retry with the clean original, such as orig/Celeste.exe from an Everest install.`);
    }
    const patchedAssembly = fs.readFile('/libsdl/CustomCeleste.dll');
    const generatedHook = fs.readFile('/libsdl/Celeste/Everest/MMHOOK_Celeste.dll');
    if (!patchedAssembly?.length || !containsAscii(patchedAssembly, 'Celeste.Mod.Everest')) {
      throw new Error('Everest reported a successful patch, but its loader code is missing from the output assembly. The game was not marked ready.');
    }
    if (!generatedHook?.length) {
      throw new Error('Everest reported a successful patch, but its generated hook assembly is missing. The game was not marked ready.');
    }
    const everestFolder = await root.getDirectoryHandle('Celeste').then(folder => folder.getDirectoryHandle('Everest'));
    await writeBytes(root, 'CustomCeleste.dll', patchedAssembly);
    await writeBytes(everestFolder, 'MMHOOK_Celeste.dll', generatedHook);
    await writeBytes(root, 'MMHOOK_Celeste.dll', generatedHook);
    const patchValue = `${manifest.everestRuntime.id}:everest-v12:${await hashHex(patchedAssembly)}:${await hashHex(generatedHook)}`;
    await writeText(root, patchMarker, patchValue);
    status.textContent = 'Restarting Celeste to load the verified Everest runtime…';
    location.reload();
    return;
  }

  const play = await waitForPlayButton();
  document.querySelector('#startup').remove();
  document.querySelector('link[href="./public.css"]')?.remove();
  play.click();
}

const url = new URL(location.href);
url.searchParams.set('mode', MODE);
url.searchParams.set('gym', gymKey);
url.searchParams.set('mods', '1');
url.searchParams.set('prepatched', '1');
url.searchParams.delete('everest');
url.searchParams.delete('autoplay');
if (url.href !== location.href) history.replaceState(null, '', url);

withSaveSession(navigator.locks, async () => {
  await start();
  await new Promise(() => {});
}).catch(fail);
