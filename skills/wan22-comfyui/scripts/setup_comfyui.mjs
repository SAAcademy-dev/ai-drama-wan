#!/usr/bin/env node
// setup_comfyui.mjs - 켜져 있는 ComfyUI 에 이 스킬이 쓰는 확장 노드와 모델이 있는지 확인하고, 없으면 설치한다.
//
//   node setup_comfyui.mjs                     확인만 (기본)
//   node setup_comfyui.mjs --install           빠진 확장 노드 설치 + 모델 다운로드
//   node setup_comfyui.mjs --install --only talk,tts
//   node setup_comfyui.mjs --install --models-dir "D:\ComfyUI\models"   모델 폴더를 직접 지정
//   [--url http://127.0.0.1:8188]
//
// 기능 묶음: i2v (일반 컷, Wan 2.2) / talk (대사 컷 립싱크, InfiniteTalk) / tts (대사 음성, Qwen3-TTS)

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { Comfy, log, sleep } from './comfy_lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = { only: ['i2v', 'talk', 'tts'] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], next = () => argv[++i];
  if (a === '--install') opt.install = true;
  else if (a === '--only') opt.only = next().split(',').map(s => s.trim()).filter(Boolean);
  else if (a === '--models-dir') opt.modelsDir = next();
  else if (a === '--url') opt.url = next();
  else if (a === '--skip-ffmpeg') opt.skipFfmpeg = true;
  else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 9).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }
  else { console.error(`알 수 없는 옵션: ${a}`); process.exit(2); }
}
const spec = JSON.parse(fs.readFileSync(path.join(here, '..', 'models.json'), 'utf8'));
const wantFor = x => x.for.some(f => opt.only.includes(f));
let problems = 0;
const ok = m => console.log(`  ✓ ${m}`);
const bad = m => { problems++; console.log(`  ✗ ${m}`); };

// ---------- FFmpeg ----------
console.log('FFmpeg (합본)');
const ff = opt.skipFfmpeg ? { status: 0, stdout: '확인 건너뜀 (--skip-ffmpeg)' } : spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
if (ff.status === 0) ok(ff.stdout.split('\n')[0].slice(0, 60));
else bad('ffmpeg 를 찾을 수 없습니다. Windows: winget install Gyan.FFmpeg  / macOS: brew install ffmpeg  설치 후 터미널을 다시 여세요.');

// ---------- ComfyUI ----------
console.log('ComfyUI');
let comfy;
try { comfy = await Comfy.connect(opt.url); } catch (e) { bad(e.message); finish(); }
const stats = await comfy.api('/system_stats');
const dev = stats.devices?.[0];
ok(`${comfy.url}  v${stats.system?.comfyui_version || '?'}  ${dev ? `${dev.name.replace(/^cuda:\d+ /, '').replace(/ :.*$/, '')} ${(dev.vram_total / 1e9).toFixed(1)}GB` : 'GPU 없음'}`);
if (!dev || !/cuda/i.test(dev.type || dev.name)) bad('NVIDIA GPU(CUDA)가 필요합니다. 대사 컷 립싱크와 TTS 는 CPU/Mac 에서 사실상 돌지 않습니다.');
else if (dev.vram_total < 11e9) bad(`GPU 메모리 ${(dev.vram_total / 1e9).toFixed(1)}GB. 12GB 이상을 권장합니다(그보다 작으면 매우 느리거나 메모리 부족).`);

// ---------- 확장 노드 ----------
console.log('확장 노드');
let info = await comfy.objectInfo();
const missingNodes = spec.nodes.filter(n => wantFor(n) && !info[n.check]);
for (const n of spec.nodes.filter(wantFor)) (info[n.check] ? ok : bad)(`${n.id}${info[n.check] ? '' : ' 없음'}`);
if (missingNodes.length && opt.install) {
  const post = (p, body) => comfy.api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    for (const n of missingNodes) {
      let version = 'latest';
      try { version = (await (await fetch(`https://api.comfy.org/nodes/${n.id}`)).json()).latest_version?.version || 'latest'; } catch { /* registry 접근 불가 */ }
      await post('/v2/manager/queue/task', { kind: 'install', ui_id: `setup-${n.id}`, client_id: 'wan22-setup', params: { id: n.id, version, selected_version: 'latest', mode: 'cache', channel: 'default' } });
      log(`${n.id} ${version} 설치 요청`);
    }
    await post('/v2/manager/queue/start', {});
    for (let i = 0; i < 200; i++) { await sleep(3000); const s = await comfy.api('/v2/manager/queue/status'); if (!s.is_processing) break; }
    log('ComfyUI 재시작');
    try { await post('/v2/manager/reboot', {}); } catch { /* 재시작하며 연결이 끊긴다 */ }
    await sleep(10000);
    for (let i = 0; i < 60; i++) { try { await comfy.api('/system_stats'); break; } catch { await sleep(4000); } }
    comfy.info = null; info = await comfy.objectInfo();
    for (const n of missingNodes) { if (info[n.check]) { problems--; ok(`${n.id} 설치됨`); } else bad(`${n.id} 설치 후에도 노드가 없습니다. ComfyUI 화면의 확장 관리(Manager)에서 "${n.id}" 를 직접 설치하고 재시작하세요.`); }
  } catch (e) {
    bad(`자동 설치 실패(${e.message.slice(0, 120)}). ComfyUI 화면의 확장 관리(Manager)에서 ${missingNodes.map(n => n.id).join(', ')} 를 설치하고 재시작하세요.`);
  }
}

// ---------- ComfyUI 기본 노드 ----------
const needCore = [...new Set(Object.entries(spec.core_nodes).filter(([k]) => opt.only.includes(k)).flatMap(([, v]) => v))];
const lackCore = needCore.filter(n => !info[n]);
if (lackCore.length) bad(`ComfyUI 기본 노드가 없습니다: ${lackCore.join(', ')}. ComfyUI 를 최신 버전으로 업데이트하세요.`);
else ok('ComfyUI 기본 노드 (Wan, InfiniteTalk, 오디오, 비디오)');

// ---------- 모델 ----------
console.log('모델');
const assets = {};
try {
  let offset = 0;
  for (let p = 0; p < 20; p++) {
    const a = await comfy.api(`/api/assets?limit=500&offset=${offset}`);
    for (const x of a.assets || []) if ((x.tags || []).includes('models')) assets[x.name] = true;
    if (!a.has_more) break;
    offset += (a.assets || []).length;
  }
} catch { /* assets API 없는 버전 */ }
const listCache = {};
const listed = async folder => (listCache[folder] ??= await comfy.api(`/api/models/${folder}`).catch(() => []));
let folderPaths = null;
try { folderPaths = await comfy.api('/internal/folder_paths'); } catch { /* 없음 */ }
const missingModels = [];
for (const m of spec.models.filter(wantFor)) {
  const have = assets[m.name] || (await listed(m.folder)).some(n => path.basename(n) === m.name);
  if (have) ok(`${m.name}`);
  else { missingModels.push(m); bad(`${m.name}  (${m.folder}, ${m.gb}GB) 없음`); }
}
for (const a of spec.auto_download.filter(wantFor)) console.log(`  · ${a.name}: ${a.note} (약 ${a.gb}GB)`);

if (missingModels.length && opt.install) {
  const total = missingModels.reduce((s, m) => s + m.gb, 0);
  log(`모델 ${missingModels.length}개, 약 ${total.toFixed(1)}GB 다운로드`);
  for (const m of missingModels) {
    const dir = opt.modelsDir ? path.join(opt.modelsDir, m.folder) : folderPaths?.[m.folder]?.[0];
    if (!dir) { bad(`${m.folder} 폴더 위치를 알 수 없습니다. --models-dir "<ComfyUI>/models" 를 지정하세요.`); continue; }
    await fsp.mkdir(dir, { recursive: true });
    const dest = path.join(dir, m.name);
    const part = `${dest}.part`;
    try {
      const res = await fetch(m.url);
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const size = Number(res.headers.get('content-length')) || m.gb * 1e9;
      let got = 0, last = 0;
      const body = Readable.fromWeb(res.body);
      body.on('data', c => { got += c.length; if (Date.now() - last > 15000) { last = Date.now(); log(`  ${m.name} ${(got / 1e9).toFixed(2)} / ${(size / 1e9).toFixed(2)}GB`); } });
      await pipeline(body, fs.createWriteStream(part));
      await fsp.rename(part, dest);
      problems--; ok(`${m.name} -> ${dir}`);
    } catch (e) {
      await fsp.rm(part, { force: true });
      bad(`${m.name} 다운로드 실패: ${e.message}. 직접 받아 ${dir} 에 넣으세요: ${m.url}`);
    }
  }
}

finish();

function finish() {
  console.log('');
  if (problems > 0) {
    console.log(`준비 안 된 항목 ${problems}개.${opt.install ? '' : ' 자동으로 설치하려면 --install 을 붙여 다시 실행하세요.'}`);
    process.exit(1);
  }
  console.log('준비 완료. 모델을 새로 넣었다면 ComfyUI 를 한 번 재시작하면 목록에 바로 잡힙니다.');
  process.exit(0);
}
