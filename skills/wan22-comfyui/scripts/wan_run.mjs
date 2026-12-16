#!/usr/bin/env node
// wan_run.mjs - Send a shot list (shots.json) to ComfyUI Wan 2.2 workflows and download the clips.
// Uses only Node 18+ built-ins. ComfyUI HTTP API: /upload/image, /prompt, /history/{id}, /view
//
// Usage:
//   node wan_run.mjs --shots ./ep01/shots.json [--out ./ep01/clips] [--url http://127.0.0.1:8188]
//                    [--only s01,s02] [--draft] [--dry-run] [--overwrite] [--timeout-min 60]

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// ---------- args ----------
const argv = process.argv.slice(2);
const opt = { url: null, timeoutMin: 60 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--shots') opt.shots = next();
  else if (a === '--out') opt.out = next();
  else if (a === '--url') opt.url = next().replace(/\/$/, '');
  else if (a === '--only') opt.only = next().split(',').map(s => s.trim()).filter(Boolean);
  else if (a === '--draft') opt.draft = true;
  else if (a === '--dry-run') opt.dryRun = true;
  else if (a === '--overwrite') opt.overwrite = true;
  else if (a === '--timeout-min') opt.timeoutMin = Number(next());
  else if (a === '-h' || a === '--help') { printHelp(); process.exit(0); }
  else { console.error(`Unknown option: ${a}`); printHelp(); process.exit(2); }
}
if (!opt.shots) { printHelp(); process.exit(2); }

function printHelp() {
  console.log(`wan_run.mjs --shots <shots.json> [--out <dir>] [--url http://127.0.0.1:8188]
  --only id1,id2   run only these shot ids
  --draft          use defaults.draft size (fast preview, e.g. 480x832)
  --dry-run        build and print the patched workflow inputs, do not call ComfyUI
  --overwrite      re-render shots whose clip already exists
  --timeout-min N  per-shot wait limit (default 60)`);
}

// ---------- helpers ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toLocaleTimeString()}]`, ...a);
const readJson = async p => JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/, ''));
const exists = async p => fs.access(p).then(() => true, () => false);
const isLink = v => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1]);

// Wan wants 4n+1 frames (81 = 5 s at 16 fps)
function framesFor(seconds, fps) {
  const n = Math.max(1, Math.round((seconds * fps) / 4));
  return n * 4 + 1;
}

// ---------- binding auto-detect ----------
// A binding is [nodeId, inputName] or a list of them.
function autoDetect(wf) {
  const ids = Object.keys(wf);
  const title = id => (wf[id]._meta?.title || '').toLowerCase();
  const b = {};

  const loadImages = ids.filter(id => wf[id].class_type === 'LoadImage');
  if (loadImages.length === 1) b.image = [loadImages[0], 'image'];
  else if (loadImages.length >= 2) {
    const end = loadImages.find(id => /end|last|끝|마지막/.test(title(id)));
    const start = loadImages.find(id => id !== end && /start|first|시작|첫/.test(title(id))) || loadImages.find(id => id !== end);
    b.image = [start, 'image'];
    if (end) b.end_image = [end, 'image'];
    else b.end_image = [loadImages.find(id => id !== start), 'image'];
  }

  const audio = ids.find(id => /LoadAudio/.test(wf[id].class_type));
  if (audio) b.audio = [audio, 'audio'];

  // positive / negative: follow links from any node that has positive/negative inputs
  for (const id of ids) {
    const inp = wf[id].inputs || {};
    for (const key of ['positive', 'negative']) {
      if (b[key === 'positive' ? 'prompt' : 'negative']) continue;
      if (isLink(inp[key])) {
        const src = inp[key][0];
        if (wf[src]?.class_type === 'CLIPTextEncode') b[key === 'positive' ? 'prompt' : 'negative'] = [src, 'text'];
      }
    }
  }

  const sizeNode = ids.find(id => {
    const i = wf[id].inputs || {};
    return typeof i.width === 'number' && typeof i.height === 'number';
  });
  if (sizeNode) {
    b.width = [sizeNode, 'width'];
    b.height = [sizeNode, 'height'];
    if (typeof wf[sizeNode].inputs.length === 'number') b.length = [sizeNode, 'length'];
  }

  const seeds = [];
  for (const id of ids) {
    const i = wf[id].inputs || {};
    for (const k of ['noise_seed', 'seed']) if (typeof i[k] === 'number') seeds.push([id, k]);
  }
  if (seeds.length) b.seed = seeds;

  const prefixes = ids.filter(id => typeof wf[id].inputs?.filename_prefix === 'string').map(id => [id, 'filename_prefix']);
  if (prefixes.length) b.filename_prefix = prefixes;

  const fpsNodes = [];
  for (const id of ids) {
    const i = wf[id].inputs || {};
    if (typeof i.fps === 'number') fpsNodes.push([id, 'fps']);
    if (typeof i.frame_rate === 'number') fpsNodes.push([id, 'frame_rate']);
  }
  if (fpsNodes.length) b.fps = fpsNodes;

  const lastFrame = ids.find(id => wf[id].class_type === 'ImageFromBatch' && typeof wf[id].inputs?.batch_index === 'number');
  if (lastFrame) b.last_index = [lastFrame, 'batch_index'];
  return b;
}

function targets(binding) {
  if (!binding) return [];
  return Array.isArray(binding[0]) ? binding : [binding];
}

function setInput(wf, binding, value, field) {
  const ts = targets(binding);
  for (const [id, key] of ts) {
    if (!wf[id]) throw new Error(`binding "${field}" points to missing node ${id}`);
    wf[id].inputs[key] = value;
  }
  return ts.length;
}

// ---------- ComfyUI API ----------
async function api(pathname, init) {
  const res = await fetch(opt.url + pathname, init);
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw new Error(`${pathname} -> HTTP ${res.status}: ${typeof body === 'string' ? body.slice(0, 500) : JSON.stringify(body).slice(0, 1500)}`);
  return body;
}

async function upload(file, name = path.basename(file)) {
  const buf = await fs.readFile(file);
  const fd = new FormData();
  fd.append('image', new Blob([buf]), name);
  fd.append('type', 'input');
  fd.append('subfolder', 'wan_run');
  fd.append('overwrite', 'true');
  const r = await api('/upload/image', { method: 'POST', body: fd });
  return r.subfolder ? `${r.subfolder}/${r.name}` : r.name;
}

// Models uploaded through ComfyUI's asset API are stored under a hash file name.
// Map the original file name (asset name) to the stored file name.
let assetMap = null;
async function resolveModelNames(wf) {
  if (!assetMap) {
    assetMap = {};
    try {
      let offset = 0;
      for (let page = 0; page < 20; page++) {
        const a = await api(`/api/assets?limit=500&offset=${offset}`);
        for (const x of a.assets || []) {
          const fn = x.metadata?.filename || x.loader_path;
          if (x.name && fn && x.name !== fn && (x.tags || []).includes('models')) assetMap[x.name] = fn;
        }
        if (!a.has_more) break;
        offset += (a.assets || []).length;
      }
    } catch { /* older ComfyUI without assets API */ }
  }
  for (const node of Object.values(wf)) {
    for (const [k, v] of Object.entries(node.inputs || {})) {
      if (typeof v === 'string' && assetMap[v]) node.inputs[k] = assetMap[v];
    }
  }
}

async function waitFor(promptId) {
  const limit = Date.now() + opt.timeoutMin * 60_000;
  let lastQueueLog = 0;
  while (Date.now() < limit) {
    const h = await api(`/history/${promptId}`);
    const entry = h[promptId];
    if (entry) {
      const st = entry.status || {};
      if (st.status_str === 'error') {
        const msg = (st.messages || []).find(m => m[0] === 'execution_error')?.[1];
        throw new Error(`ComfyUI execution error${msg ? `: ${msg.node_type} - ${msg.exception_message}` : ''}`);
      }
      if (st.completed || entry.outputs) return entry;
    }
    if (Date.now() - lastQueueLog > 60_000) {
      lastQueueLog = Date.now();
      try {
        const q = await api('/queue');
        log(`  ...rendering (queue running ${q.queue_running?.length ?? '?'}, pending ${q.queue_pending?.length ?? '?'})`);
      } catch { /* ignore */ }
    }
    await sleep(3000);
  }
  throw new Error(`timed out after ${opt.timeoutMin} min`);
}

function collectFiles(outputs) {
  const files = [];
  for (const [nodeId, out] of Object.entries(outputs || {})) {
    for (const val of Object.values(out)) {
      if (!Array.isArray(val)) continue;
      for (const f of val) if (f && typeof f === 'object' && f.filename) files.push({ nodeId, ...f });
    }
  }
  const videoExt = /\.(mp4|webm|mov|mkv|gif)$/i;
  const real = files.filter(f => f.type !== 'temp');
  const pool = real.length ? real : files;
  return {
    videos: pool.filter(f => videoExt.test(f.filename)),
    stills: real.filter(f => /\.(png|jpe?g|webp)$/i.test(f.filename)),
  };
}

async function download(f, dest) {
  const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' });
  const res = await fetch(`${opt.url}/view?${q}`);
  if (!res.ok) throw new Error(`/view ${f.filename} -> HTTP ${res.status}`);
  await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
}

// ---------- main ----------
const shotsPath = path.resolve(opt.shots);
const baseDir = path.dirname(shotsPath);
const spec = await readJson(shotsPath);
const defaults = spec.defaults || {};
const outDir = path.resolve(opt.out || path.join(baseDir, defaults.out || 'clips'));
await fs.mkdir(outDir, { recursive: true });
const rel = p => (p ? path.resolve(baseDir, p) : p);

const wfCache = new Map();
async function loadMode(mode) {
  if (wfCache.has(mode)) return wfCache.get(mode);
  const m = (spec.workflows || {})[mode];
  if (!m?.workflow) throw new Error(`workflows.${mode}.workflow is not set in shots.json`);
  const wf = await readJson(rel(m.workflow));
  if (wf.nodes && wf.links) throw new Error(`${m.workflow} is a UI workflow. In ComfyUI use Workflow > Export (API) and point to that file.`);
  const auto = autoDetect(wf);
  const manual = m.bindings ? await readJson(rel(m.bindings)) : {};
  const entry = { wf, bindings: { ...auto, ...manual }, auto, manual };
  wfCache.set(mode, entry);
  return entry;
}

let shots = spec.shots || [];
if (opt.only) shots = shots.filter(s => opt.only.includes(s.id));
if (!shots.length) { console.error('No shots to run.'); process.exit(1); }

const manifestPath = path.join(outDir, 'manifest.json');
const manifest = (await exists(manifestPath)) ? await readJson(manifestPath) : { shots: {} };
const saveManifest = () => fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

if (!opt.dryRun) {
  // ComfyUI Desktop uses port 8000, portable/manual installs use 8188
  const candidates = opt.url ? [opt.url] : [defaults.comfy_url, 'http://127.0.0.1:8000', 'http://127.0.0.1:8188'].filter(Boolean);
  let found = null;
  for (const u of candidates) {
    opt.url = u.replace(/\/$/, '');
    try { await api('/system_stats'); found = opt.url; break; } catch { /* try next */ }
  }
  if (!found) { console.error(`Cannot reach ComfyUI at ${candidates.join(' or ')}. Start ComfyUI first (or pass --url).`); process.exit(1); }
  log(`ComfyUI: ${found}`);
}

let ok = 0, fail = 0, skipped = 0;
for (const [idx, shot] of shots.entries()) {
  const mode = shot.mode || defaults.mode || 'i2v';
  const tag = `[${idx + 1}/${shots.length}] ${shot.id} (${mode})`;
  if (mode === 'talk') { log(`${tag} skip (대사 컷은 talk_run.mjs 로 렌더)`); skipped++; continue; }
  const existing = manifest.shots[shot.id];
  if (!opt.overwrite && !opt.dryRun && existing?.status === 'done' && existing.files?.length &&
      (await Promise.all(existing.files.map(f => exists(path.join(outDir, f))))).every(Boolean)) {
    log(`${tag} skip (already rendered: ${existing.files.join(', ')})`); skipped++; continue;
  }
  const t0 = Date.now();
  try {
    const { wf: base, bindings } = await loadMode(mode);
    const wf = structuredClone(base);
    const size = opt.draft && defaults.draft ? defaults.draft : {};
    const fps = shot.fps ?? defaults.fps ?? 16;
    const seconds = shot.seconds ?? defaults.seconds ?? 5;
    const values = {
      prompt: [shot.prompt?.trim().replace(/[.,\s]+$/, ''), defaults.prompt_suffix].filter(Boolean).join(', '),
      negative: shot.negative ?? defaults.negative,
      width: size.width ?? shot.width ?? defaults.width,
      height: size.height ?? shot.height ?? defaults.height,
      length: shot.frames ?? (shot.audio ? undefined : framesFor(seconds, fps)),
      last_index: undefined,
      seed: shot.seed ?? defaults.seed ?? Math.floor(Math.random() * 2 ** 32),
      fps: bindings.fps && defaults.set_fps ? fps : undefined,
      filename_prefix: `wan_run/${shot.id}`,
    };
    if (!values.prompt) throw new Error('shot.prompt is empty');
    if (/[\uAC00-\uD7A3]/.test(values.prompt)) log(`${tag} warning: prompt contains Korean. Wan follows English prompts much better.`);
    if (typeof values.length === 'number') values.last_index = values.length - 1;

    const files = { image: shot.image, end_image: shot.end_image, audio: shot.audio };
    for (const [field, p] of Object.entries(files)) {
      if (!p) continue;
      if (!bindings[field]) throw new Error(`shot has "${field}" but the ${mode} workflow has no ${field} binding`);
      let abs = rel(p);
      const m = /^@last:(.+)$/.exec(p);
      if (m && opt.dryRun) { values[field] = `(last frame of ${m[1]})`; continue; }
      if (m) {
        const prev = manifest.shots[m[1]];
        if (!prev?.last_frame) throw new Error(`${field} uses the last frame of ${m[1]}, which has not been rendered yet`);
        abs = path.join(outDir, prev.last_frame);
      }
      if (!(await exists(abs))) throw new Error(`${field} file not found: ${abs}`);
      values[field] = opt.dryRun ? `(upload) ${path.basename(abs)}` : await upload(abs, `${shot.id}_${field}${path.extname(abs) || '.png'}`);
    }
    if (bindings.image && !values.image) throw new Error(`${mode} workflow needs an image but shot.image is missing`);

    const applied = {};
    for (const [field, v] of Object.entries(values)) {
      if (v === undefined || v === null || !bindings[field]) continue;
      setInput(wf, bindings[field], v, field);
      applied[field] = v;
    }

    if (opt.dryRun) {
      log(`${tag} dry-run`);
      console.log(JSON.stringify({ applied, bindings }, null, 2));
      continue;
    }

    await resolveModelNames(wf);
    log(`${tag} queued  ${values.width ?? '?'}x${values.height ?? '?'}  frames=${values.length ?? 'auto'}  seed=${values.seed}`);
    const r = await api('/prompt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: wf, client_id: randomUUID() }),
    });
    if (r.node_errors && Object.keys(r.node_errors).length) throw new Error(`node_errors: ${JSON.stringify(r.node_errors).slice(0, 1500)}`);
    const entry = await waitFor(r.prompt_id);
    const { videos, stills } = collectFiles(entry.outputs);
    if (!videos.length) throw new Error('finished but no video output (is there a Save Video node?)');
    const saved = [];
    for (const [i, f] of videos.entries()) {
      const ext = path.extname(f.filename) || '.mp4';
      const name = videos.length === 1 ? `${shot.id}${ext}` : `${shot.id}_${i + 1}${ext}`;
      await download(f, path.join(outDir, name));
      saved.push(name);
    }
    let lastFrame;
    if (stills.length) {
      lastFrame = `${shot.id}_last${path.extname(stills[0].filename) || '.png'}`;
      await download(stills[0], path.join(outDir, lastFrame));
    }
    const sec = Math.round((Date.now() - t0) / 1000);
    manifest.shots[shot.id] = { status: 'done', mode, files: saved, last_frame: lastFrame, seed: values.seed, seconds_taken: sec, prompt_id: r.prompt_id, at: new Date().toISOString() };
    await saveManifest();
    log(`${tag} done in ${sec}s -> ${saved.join(', ')}`); ok++;
  } catch (e) {
    manifest.shots[shot.id] = { status: 'error', mode, error: e.message, at: new Date().toISOString() };
    if (!opt.dryRun) await saveManifest();
    log(`${tag} FAILED: ${e.message}`); fail++;
  }
}
log(`finished: ${ok} done, ${skipped} skipped, ${fail} failed. clips -> ${outDir}`);
process.exit(fail ? 1 : 0);
