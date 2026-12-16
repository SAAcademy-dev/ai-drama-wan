#!/usr/bin/env node
// tts_run.mjs - shots.json 의 대사를 배역 목소리(voices.json)로 한 줄씩 만든다.
// 엔진: Qwen3-TTS 1.7B (Apache-2.0, 상업 이용 가능) / ComfyUI 노드팩 qwen3-tts-fast
//
// node tts_run.mjs --shots "<작품>/wan/shots.json" [--voices "<작품>/wan/voices.json"]
//                  [--only E01-03,E01-05] [--takes 2] [--force] [--url http://127.0.0.1:8188]
//
// 결과: <작품>/audio/lines/<세그먼트>-b<비트>-<인물ID>[.tN].flac 와 <작품>/audio/lines.json
//   lines.json 의 selected 가 talk_run.mjs 에 들어가는 음성이다. 다른 테이크가 더 좋으면 selected 만 바꾼다.

import fs from 'node:fs/promises';
import path from 'node:path';
import { Comfy, log, readJson, exists, audioSeconds } from './comfy_lib.mjs';

const argv = process.argv.slice(2);
const opt = { takes: 1 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], next = () => argv[++i];
  if (a === '--shots') opt.shots = next();
  else if (a === '--voices') opt.voices = next();
  else if (a === '--only') opt.only = next().split(',').map(s => s.trim()).filter(Boolean);
  else if (a === '--takes') opt.takes = Math.max(1, Number(next()) || 1);
  else if (a === '--force') opt.force = true;
  else if (a === '--url') opt.url = next();
  else if (a === '-h' || a === '--help') { console.log('node tts_run.mjs --shots <wan/shots.json> [--voices <voices.json>] [--only ids] [--takes N] [--force]'); process.exit(0); }
  else { console.error(`알 수 없는 옵션: ${a}`); process.exit(2); }
}
if (!opt.shots) { console.error('--shots 를 지정하세요.'); process.exit(2); }

const shotsPath = path.resolve(opt.shots);
const wanDir = path.dirname(shotsPath);
const spec = await readJson(shotsPath);
const voicesPath = path.resolve(opt.voices || path.join(wanDir, 'voices.json'));
const voices = await readJson(voicesPath, null);
if (!voices) { console.error(`${voicesPath} 가 없습니다. SKILL.md 의 voices.json 형식대로 먼저 만드세요.`); process.exit(1); }
const audioDir = path.resolve(wanDir, spec.defaults?.audio_dir || '../audio');
const linesDir = path.join(audioDir, 'lines');
const manifestPath = path.join(audioDir, 'lines.json');
await fs.mkdir(linesDir, { recursive: true });
const manifest = await readJson(manifestPath, {});

// 대사 모으기 (같은 비트가 여러 조각에 걸쳐 있어도 한 번만)
const todo = new Map();
for (const shot of spec.shots || []) {
  if (opt.only && !opt.only.includes(shot.id)) continue;
  for (const d of shot.dialogue || []) {
    const id = d.speaker_id || d.speaker;
    const key = `${shot.segment || shot.id}-b${d.beat ?? 0}-${id}`;
    if (!todo.has(key)) todo.set(key, { key, id, name: d.speaker, text: d.line, delivery: d.delivery_en || d.delivery || '' });
  }
}
if (!todo.size) { console.log('만들 대사가 없습니다.'); process.exit(0); }

// 목소리 설정 확인
const lang = voices.language || 'Korean';
const missingVoice = [...new Set([...todo.values()].map(t => t.id))].filter(id => !voices[id]);
if (missingVoice.length) { console.error(`voices.json 에 목소리가 없는 인물: ${missingVoice.join(', ')}`); process.exit(1); }

const comfy = await Comfy.connect(opt.url);
log(`ComfyUI: ${comfy.url}`);
await comfy.hasNodes('Qwen3TTSFastLoader', 'Qwen3TTSFastVoiceDesign', 'Qwen3TTSFastVoiceClone', 'Qwen3TTSFastUnload', 'LoadAudio', 'SaveAudio', 'EmptyAudio');

const wf = {};
const want = [];
const loaders = {};
const loader = model => {
  if (!loaders[model]) {
    const id = `load_${Object.keys(loaders).length}`;
    wf[id] = { class_type: 'Qwen3TTSFastLoader', inputs: { model_name: model, device: 'cuda:0', dtype: 'bfloat16', attention: 'sdpa', max_seq_len: 2048, warmup: true } };
    loaders[model] = id;
  }
  return [loaders[model], 0];
};
const refNode = {};
let n = 0;
for (const t of todo.values()) {
  for (let take = 1; take <= opt.takes; take++) {
    const file = path.join(linesDir, `${t.key}${opt.takes > 1 ? `.t${take}` : ''}.flac`);
    if (!opt.force && await exists(file)) continue;
    const v = voices[t.id];
    const seed = (voices.seed ?? 42) + (take - 1) * 1000 + (v.seed_offset || 0);
    const common = { text: t.text, language: v.language || lang, seed, temperature: v.temperature ?? voices.temperature ?? 0.9, top_p: 0.8, repetition_penalty: 1.1, max_new_tokens: 1024 };
    const nid = `tts_${n++}`;
    if (v.mode === 'clone') {
      if (!v.ref || !v.ref_text) { console.error(`${t.id}: clone 은 ref(음성 파일)와 ref_text(그 음성의 정확한 대사)가 필요합니다.`); process.exit(1); }
      if (!refNode[t.id]) {
        const up = await comfy.upload(path.resolve(path.dirname(voicesPath), v.ref), 'wan_tts_ref');
        refNode[t.id] = `ref_${t.id}`;
        wf[refNode[t.id]] = { class_type: 'LoadAudio', inputs: { audio: up } };
      }
      wf[nid] = { class_type: 'Qwen3TTSFastVoiceClone', inputs: { model: loader('Qwen/Qwen3-TTS-12Hz-1.7B-Base'), ref_audio: [refNode[t.id], 0], ref_text: v.ref_text, x_vector_only: false, ...common } };
    } else {
      if (!v.description) { console.error(`${t.id}: design 은 영어 description(목소리 설명)이 필요합니다.`); process.exit(1); }
      const desc = `${v.description}${t.delivery ? ` Delivery: ${t.delivery}` : ''}`;
      wf[nid] = { class_type: 'Qwen3TTSFastVoiceDesign', inputs: { model: loader('Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign'), voice_description: desc, ...common } };
    }
    wf[`save_${nid}`] = { class_type: 'SaveAudio', inputs: { audio: [nid, 0], filename_prefix: `wan_tts/${t.key}` } };
    want.push({ ...t, take, file, saveId: `save_${nid}`, mode: v.mode || 'design' });
  }
}

if (want.length) {
  log(`대사 ${want.length}개 생성 (${[...new Set(want.map(w => w.name))].join(', ')})`);
  const t0 = Date.now();
  try {
    const hist = await comfy.run(wf, { label: 'TTS', timeoutMin: 60 });
    for (const w of want) {
      const f = hist.outputs?.[w.saveId]?.audio?.[0];
      if (!f) { log(`  ${w.key}: 결과 없음`); continue; }
      await comfy.download(f, w.file);
      const sec = await audioSeconds(w.file);
      const m = manifest[w.key] ||= { speaker_id: w.id, speaker: w.name, text: w.text, takes: [] };
      Object.assign(m, { speaker_id: w.id, speaker: w.name, text: w.text, delivery: w.delivery, mode: w.mode });
      const rel = path.relative(audioDir, w.file).split(path.sep).join('/');
      m.takes = [...(m.takes || []).filter(x => x.file !== rel), { file: rel, seconds: sec && Math.round(sec * 100) / 100, take: w.take }];
      if (!m.selected || opt.force) m.selected = rel;
      log(`  ${w.key}  ${sec ? sec.toFixed(2) + 's' : ''}  ${w.name}: ${w.text}`);
    }
    log(`TTS 완료 ${Math.round((Date.now() - t0) / 1000)}초`);
  } finally {
    // qwen3-tts-fast 는 모델을 GPU 에 고정해 둔다. 내리지 않으면 이어지는 영상 렌더가 GPU 를 못 쓴다.
    try {
      await comfy.run({ e: { class_type: 'EmptyAudio', inputs: { duration: 0.1, sample_rate: 24000, channels: 1 } }, u: { class_type: 'Qwen3TTSFastUnload', inputs: { audio: ['e', 0], enabled: true } }, p: { class_type: 'PreviewAudio', inputs: { audio: ['u', 0] } } }, { label: 'TTS 모델 해제', timeoutMin: 5 });
    } catch (e) { log(`TTS 모델 해제 실패: ${e.message}`); }
    await comfy.free();
  }
} else log('새로 만들 대사가 없습니다 (이미 있음, 다시 만들려면 --force).');

await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
console.log(`대사 목록: ${manifestPath}`);
console.log('다음: 음성을 듣고 어색한 줄은 --takes 로 다시 뽑거나 voices.json 을 고친 뒤, node talk_run.mjs --shots ... 로 대사 컷을 렌더하세요.');
