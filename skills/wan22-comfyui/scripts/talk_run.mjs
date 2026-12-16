#!/usr/bin/env node
// talk_run.mjs - 대사 컷(mode: "talk")을 InfiniteTalk(Wan 2.1 기반, Apache-2.0)로 렌더한다.
// 화자의 음성은 화자 얼굴 영역(마스크)에만, 나머지 인물 영역에는 무음을 묶는다.
// 그래서 A 의 입이 움직이는데 B 의 음성이 나오는 일이 생기지 않는다.
//
// node talk_run.mjs --shots "<작품>/wan/shots.json" [--only E01-01,E01-03] [--overwrite] [--dry-run] [--url ...]
//
// 입력: shots.json 의 talk 컷 + <작품>/audio/lines.json (tts_run.mjs 결과)
// 결과: <작품>/clips/wan/<id>.mp4 (25fps, 대사 음성 포함), manifest.json 에 기록

import fs from 'node:fs/promises';
import path from 'node:path';
import { Comfy, log, readJson, exists } from './comfy_lib.mjs';

const argv = process.argv.slice(2);
const opt = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], next = () => argv[++i];
  if (a === '--shots') opt.shots = next();
  else if (a === '--only') opt.only = next().split(',').map(s => s.trim()).filter(Boolean);
  else if (a === '--overwrite') opt.overwrite = true;
  else if (a === '--dry-run') opt.dryRun = true;
  else if (a === '--url') opt.url = next();
  else if (a === '-h' || a === '--help') { console.log('node talk_run.mjs --shots <wan/shots.json> [--only ids] [--overwrite] [--dry-run]'); process.exit(0); }
  else { console.error(`알 수 없는 옵션: ${a}`); process.exit(2); }
}
if (!opt.shots) { console.error('--shots 를 지정하세요.'); process.exit(2); }

const shotsPath = path.resolve(opt.shots);
const wanDir = path.dirname(shotsPath);
const spec = await readJson(shotsPath);
const D = spec.defaults || {};
const T = {
  unet: 'wan2.1-i2v-14b-480p-Q4_K_M.gguf',
  lora: 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors',
  patch: 'wan2.1_infiniteTalk_multi_fp16.safetensors',
  audio_encoder: 'wav2vec2-chinese-base_fp16.safetensors',
  clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae: 'wan_2.1_vae.safetensors',
  steps: 6, fps: 25, chunk: 81, motion_frames: 9,
  lead: 0.25, gap: 0.35, tail: 0.45, audio_scale: 1,
  negative_hint: '',
  ...(D.talk || {}),
};
const vertical = (spec.aspectRatio || '9:16') === '9:16';
const W = T.width || (vertical ? 480 : 832);
const H = T.height || (vertical ? 832 : 480);
const audioDir = path.resolve(wanDir, D.audio_dir || '../audio');
const lines = await readJson(path.join(audioDir, 'lines.json'), {});
const outDir = path.resolve(wanDir, D.out || 'clips');
const manifestPath = path.join(outDir, 'manifest.json');
await fs.mkdir(outDir, { recursive: true });
const manifest = await readJson(manifestPath, { shots: {} });

// ---------- 마스크 ----------
const NAMED = {
  full: [0, 0, 1, 1], left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], center: [0.25, 0, 0.5, 1],
  'left-third': [0, 0, 0.34, 1], 'middle-third': [0.33, 0, 0.34, 1], 'right-third': [0.66, 0, 0.34, 1],
  top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5],
};
function maskRect(specv) {
  if (Array.isArray(specv) && specv.length === 4) return specv.map(Number);
  if (typeof specv === 'string' && NAMED[specv]) return NAMED[specv];
  return null;
}

// ---------- 검사: 화자와 영역이 1:1 로 묶이는지 ----------
function planShot(shot) {
  const chars = (shot.characters || []).map(c => (typeof c === 'string' ? { id: c } : c));
  const onScreen = new Set(chars.map(c => c.id));
  const dlg = shot.dialogue || [];
  if (!dlg.length) throw new Error('대사가 없는 컷입니다. mode 를 i2v 로 두고 wan_run.mjs 로 렌더하세요.');
  const off = dlg.filter(d => !onScreen.has(d.speaker_id));
  if (off.length === dlg.length) throw new Error(`화자(${[...new Set(off.map(d => d.speaker))].join(', ')})가 화면에 없습니다. 목소리만 나오는 컷이므로 립싱크하지 말고 i2v 로 렌더한 뒤 편집에서 음성을 얹으세요.`);
  if (off.length) throw new Error(`화면 밖 화자(${[...new Set(off.map(d => d.speaker))].join(', ')})의 대사가 섞여 있습니다. 컷을 나누거나 shot.characters 를 고치세요.`);
  // 화자 순서: A..A 또는 A..A B..B 만 가능 (InfiniteTalk 는 두 음성을 차례로 붙인다)
  const order = [];
  for (const d of dlg) if (order[order.length - 1] !== d.speaker_id) order.push(d.speaker_id);
  if (new Set(order).size !== order.length) throw new Error(`화자가 ${order.join('→')} 순서로 오갑니다. 한 컷에는 A→B 까지만 됩니다. 컷을 나누세요.`);
  if (order.length > 2) throw new Error(`한 컷에 화자가 ${order.length}명입니다. 2명까지만 됩니다. 컷을 나누세요.`);
  // 음성 파일
  const tracks = order.map(id => {
    const items = dlg.filter(d => d.speaker_id === id).map(d => {
      const key = `${shot.segment || shot.id}-b${d.beat ?? 0}-${id}`;
      const m = lines[key];
      if (!m?.selected) throw new Error(`${key} (${d.speaker}: ${d.line}) 음성이 없습니다. tts_run.mjs 를 먼저 실행하세요.`);
      const sec = (m.takes || []).find(t => t.file === m.selected)?.seconds;
      return { key, file: path.join(audioDir, m.selected), seconds: sec, speaker: d.speaker };
    });
    return { id, name: items[0].speaker, items };
  });
  // 마스크
  const masks = shot.talk?.masks || {};
  const single = chars.length <= 1;
  if (!single) {
    for (const t of tracks) if (!masks[t.id]) throw new Error(`화면에 ${chars.length}명이 있어 화자 ${t.name}(${t.id})의 얼굴 영역이 필요합니다. shot.talk.masks.${t.id} 에 "left"/"right"/"center" 같은 위치나 [x,y,w,h](0~1 비율) 또는 마스크 PNG 경로를 적으세요.`);
  }
  return { chars, tracks, masks, single };
}

// ---------- 워크플로 ----------
async function buildWorkflow(comfy, shot, plan, imagePath) {
  const wf = {};
  let k = 0;
  const id = p => `${p}_${k++}`;
  const add = (p, class_type, inputs) => { const n = id(p); wf[n] = { class_type, inputs }; return [n, 0]; };

  const unet = T.unet.endsWith('.gguf') ? add('unet', 'UnetLoaderGGUF', { unet_name: T.unet }) : add('unet', 'UNETLoader', { unet_name: T.unet, weight_dtype: 'default' });
  const model = add('lora', 'LoraLoaderModelOnly', { model: unet, lora_name: T.lora, strength_model: 1 });
  const clip = add('clip', 'CLIPLoader', { clip_name: T.clip, type: 'wan', device: 'default' });
  const vae = add('vae', 'VAELoader', { vae_name: T.vae });
  const patch = add('patch', 'ModelPatchLoader', { name: T.patch });
  const aenc = add('aenc', 'AudioEncoderLoader', { audio_encoder_name: T.audio_encoder });
  const listenHint = plan.single ? '' : ' Only the speaking person moves their lips; everyone else listens silently with lips closed.';
  const pos = add('pos', 'CLIPTextEncode', { clip, text: `${shot.prompt || ''}${listenHint} ${D.prompt_suffix || ''}`.trim() });
  const neg = add('neg', 'ConditioningZeroOut', { conditioning: pos });
  const img = add('img', 'LoadImage', { image: await comfy.upload(imagePath, 'wan_talk') });

  // 음성 트랙: 앞 여백 + 대사 + 사이 여백 ... + 끝 여백
  const sr = 24000;
  const silence = sec => add('sil', 'EmptyAudio', { duration: Math.round(sec * 100) / 100, sample_rate: sr, channels: 1 });
  const cat = (a, b) => add('cat', 'AudioConcat', { audio1: a, audio2: b, direction: 'after' });
  const trackSeconds = [];
  const trackNodes = [];
  for (const [ti, t] of plan.tracks.entries()) {
    let node = ti === 0 ? silence(T.lead) : null;
    let sec = ti === 0 ? T.lead : 0;
    for (const [ii, it] of t.items.entries()) {
      const la = add('line', 'LoadAudio', { audio: await comfy.upload(it.file, 'wan_talk') });
      node = node ? cat(node, la) : la;
      sec += it.seconds || 0;
      if (ii < t.items.length - 1) { node = cat(node, silence(T.gap)); sec += T.gap; }
    }
    if (ti === plan.tracks.length - 1) { node = cat(node, silence(T.tail)); sec += T.tail; }
    else { node = cat(node, silence(T.gap)); sec += T.gap; }
    trackNodes.push(node); trackSeconds.push(sec);
  }
  // 듣는 사람 트랙: 아주 짧은 무음 (InfiniteTalk 는 두 음성을 차례로 이어 붙이므로 사실상 입을 다문다)
  let mode = 'single_speaker';
  let a2 = null, m1 = null, m2 = null;
  if (!plan.single) {
    mode = 'two_speakers';
    const maskOf = async spec => {
      const r = maskRect(spec);
      if (r) {
        const base = add('mbase', 'SolidMask', { value: 0, width: W, height: H });
        const box = add('mbox', 'SolidMask', { value: 1, width: Math.max(1, Math.round(r[2] * W)), height: Math.max(1, Math.round(r[3] * H)) });
        return add('mask', 'MaskComposite', { destination: base, source: box, x: Math.round(r[0] * W), y: Math.round(r[1] * H), operation: 'add' });
      }
      const f = path.resolve(wanDir, String(spec));
      if (!(await exists(f))) throw new Error(`마스크 파일이 없습니다: ${f}`);
      return add('mfile', 'LoadImageMask', { image: await comfy.upload(f, 'wan_talk'), channel: 'red' });
    };
    m1 = await maskOf(plan.masks[plan.tracks[0].id]);
    if (plan.tracks[1]) {
      m2 = await maskOf(plan.masks[plan.tracks[1].id]);
      a2 = trackNodes[1];
    } else {
      // 듣는 사람 영역: 지정했으면 그 영역들, 아니면 화자 영역을 뺀 나머지
      const others = plan.chars.filter(c => c.id !== plan.tracks[0].id && plan.masks[c.id]);
      if (others.length) {
        m2 = await maskOf(plan.masks[others[0].id]);
        for (const o of others.slice(1)) m2 = add('mor', 'MaskComposite', { destination: m2, source: await maskOf(plan.masks[o.id]), x: 0, y: 0, operation: 'or' });
      } else {
        m2 = add('mrest', 'MaskComposite', { destination: add('mfull', 'SolidMask', { value: 1, width: W, height: H }), source: m1, x: 0, y: 0, operation: 'subtract' });
      }
      a2 = silence(0.08);
      trackSeconds.push(0.08);
    }
  }
  const e1 = add('enc', 'AudioEncoderEncode', { audio_encoder: aenc, audio: trackNodes[0] });
  const e2 = a2 ? add('enc', 'AudioEncoderEncode', { audio_encoder: aenc, audio: a2 }) : null;

  const total = trackSeconds.reduce((x, y) => x + y, 0);
  const need = Math.ceil(total * T.fps) + 1;
  const step = T.chunk - T.motion_frames;
  const chunks = 1 + Math.max(0, Math.ceil((need - T.chunk) / step));
  const sel = add('sel', 'KSamplerSelect', { sampler_name: 'euler' });
  let frames = null;
  for (let c = 0; c < chunks; c++) {
    const itn = add('it', 'WanInfiniteTalkToVideo', {
      mode, model, model_patch: patch, positive: pos, negative: neg, vae, width: W, height: H, length: T.chunk,
      audio_encoder_output_1: e1, motion_frame_count: T.motion_frames, audio_scale: T.audio_scale, start_image: img,
      ...(mode === 'two_speakers' ? { 'mode.audio_encoder_output_2': e2, 'mode.mask_1': m1, 'mode.mask_2': m2 } : {}),
      ...(frames ? { previous_frames: frames } : {}),
    });
    const o = n => [itn[0], n];
    const noise = add('noise', 'RandomNoise', { noise_seed: (shot.seed ?? 42) + c });
    const guider = add('cfg', 'CFGGuider', { model: o(0), positive: o(1), negative: o(2), cfg: 1 });
    const sigmas = add('sch', 'BasicScheduler', { model: o(0), scheduler: 'normal', steps: T.steps, denoise: 1 });
    const lat = add('smp', 'SamplerCustomAdvanced', { noise, guider, sampler: sel, sigmas, latent_image: o(3) });
    const dec = add('dec', 'VAEDecode', { samples: lat, vae });
    if (frames) {
      const trimmed = add('trim', 'ImageFromBatch', { image: dec, batch_index: T.motion_frames, length: 4096 });
      frames = add('join', 'ImageBatch', { image1: frames, image2: trimmed });
    } else frames = dec;
  }
  const cut = add('cut', 'ImageFromBatch', { image: frames, batch_index: 0, length: need });
  const mix = a2 ? cat(trackNodes[0], a2) : trackNodes[0];
  const video = add('video', 'CreateVideo', { images: cut, fps: T.fps, audio: mix });
  add('save', 'SaveVideo', { video, filename_prefix: `wan_talk/${shot.id}`, format: 'auto', codec: 'auto' });
  return { wf, total, chunks, mode };
}

// ---------- main ----------
const shots = (spec.shots || []).filter(s => s.mode === 'talk' && (!opt.only || opt.only.includes(s.id)));
if (!shots.length) { console.log('talk 컷이 없습니다.'); process.exit(0); }
const comfy = opt.dryRun ? null : await Comfy.connect(opt.url);
if (comfy) {
  log(`ComfyUI: ${comfy.url}`);
  await comfy.hasNodes('WanInfiniteTalkToVideo', 'ModelPatchLoader', 'AudioEncoderLoader', 'EmptyAudio', 'AudioConcat', 'SolidMask', 'MaskComposite', T.unet.endsWith('.gguf') ? 'UnetLoaderGGUF' : 'UNETLoader');
  await comfy.free();
}
let ok = 0, fail = 0, skip = 0;
for (const [i, shot] of shots.entries()) {
  const tag = `[${i + 1}/${shots.length}] ${shot.id} (talk)`;
  const prev = manifest.shots[shot.id];
  if (!opt.overwrite && !opt.dryRun && prev?.status === 'done' && prev.mode === 'talk' && await exists(path.join(outDir, prev.files?.[0] || '-'))) { log(`${tag} 이미 있음`); skip++; continue; }
  try {
    const plan = planShot(shot);
    let image = shot.image;
    if (typeof image === 'string' && image.startsWith('@last:')) {
      const from = manifest.shots[image.slice(6)];
      if (!from?.last_frame) throw new Error(`${image} 의 마지막 프레임이 아직 없습니다.`);
      image = path.join(outDir, from.last_frame);
    } else image = path.resolve(wanDir, image || '');
    if (!(await exists(image))) throw new Error(`키프레임이 없습니다: ${image}`);
    const who = plan.tracks.map(t => `${t.name}(${t.items.length}줄)`).join(' → ');
    const listeners = plan.chars.filter(c => !plan.tracks.some(t => t.id === c.id)).map(c => c.name || c.id);
    if (opt.dryRun) {
      log(`${tag} 화자 ${who}${listeners.length ? ` / 입 다무는 인물: ${listeners.join(', ')}` : ''} / 영역 ${JSON.stringify(plan.masks)}`);
      ok++; continue;
    }
    const t0 = Date.now();
    const { wf, total, chunks, mode } = await buildWorkflow(comfy, shot, plan, image);
    log(`${tag} 화자 ${who}${listeners.length ? ` / 입 다무는 인물: ${listeners.join(', ')}` : ''} / ${total.toFixed(2)}초, ${chunks}구간, ${mode}`);
    if (shot.seconds && Math.abs(total - shot.seconds) > 1) log(`  참고: 콘티 ${shot.seconds}초, 실제 대사 길이 ${total.toFixed(1)}초`);
    const hist = await comfy.run(wf, { label: shot.id, timeoutMin: 30 + chunks * 15 });
    const v = comfy.outputs(hist, /\.(mp4|webm|mov)$/i)[0];
    if (!v) throw new Error('결과 영상이 없습니다');
    const name = `${shot.id}.mp4`;
    await comfy.download(v, path.join(outDir, name));
    const sec = Math.round((Date.now() - t0) / 1000);
    manifest.shots[shot.id] = { status: 'done', mode: 'talk', files: [name], seconds: Math.round(total * 100) / 100, speakers: plan.tracks.map(t => t.id), listeners: plan.chars.filter(c => !plan.tracks.some(t => t.id === c.id)).map(c => c.id), seconds_taken: sec, at: new Date().toISOString() };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    log(`${tag} 완료 ${sec}초 -> ${name}`);
    ok++;
  } catch (e) {
    log(`${tag} 실패: ${e.message}`);
    manifest.shots[shot.id] = { status: 'error', mode: 'talk', error: e.message, at: new Date().toISOString() };
    if (!opt.dryRun) await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    fail++;
  }
}
log(`끝: 완료 ${ok}, 건너뜀 ${skip}, 실패 ${fail}. 결과 -> ${outDir}`);
process.exitCode = fail ? 1 : 0;
