#!/usr/bin/env node
// storyboard_to_shots.mjs - ai-dramaskill 작품 폴더(storyboard.json + script.json + cast.json)를
// Wan 2.2 렌더 목록(wan/shots.json)으로 바꾼다. Node 18+ 기본 모듈만 사용.
//
// node storyboard_to_shots.mjs "<작품 폴더>" [--episode 1] [--frames <폴더>] [--max-clip 5]
//
// 결과
//   <작품>/wan/shots.json          : wan_run.mjs 입력. prompt 는 영어로 다듬어야 함(prompt_ko 참고)
//   <작품>/wan/키프레임-준비.md      : 아직 없는 키프레임 목록과 이미지 프롬프트, 참조할 설정화

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = { episode: null, maxClip: 5 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--episode') opt.episode = Number(argv[++i]);
  else if (a === '--frames') opt.frames = argv[++i];
  else if (a === '--max-clip') opt.maxClip = Number(argv[++i]);
  else if (a === '-h' || a === '--help') { console.log('node storyboard_to_shots.mjs "<작품 폴더>" [--episode N] [--frames <폴더>] [--max-clip 5]'); process.exit(0); }
  else if (!opt.work) opt.work = a;
  else { console.error(`알 수 없는 옵션: ${a}`); process.exit(2); }
}
if (!opt.work) { console.error('작품 폴더를 지정하세요.'); process.exit(2); }

const work = path.resolve(opt.work);
const readJson = async (p, fallback) => {
  try { return JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (e) { if (fallback !== undefined) return fallback; throw new Error(`${p} 를 읽을 수 없습니다: ${e.message}`); }
};
const exists = p => fs.access(p).then(() => true, () => false);
const posix = p => p.split(path.sep).join('/');

const sb = await readJson(path.join(work, 'storyboard.json'));
const script = await readJson(path.join(work, 'script.json'), null);
const cast = await readJson(path.join(work, 'cast.json'), null);
const art = await readJson(path.join(work, 'art.json'), null);
const outline = await readJson(path.join(work, 'outline.json'), null);

const episode = opt.episode != null ? sb.episodes.find(e => e.ep === opt.episode) : sb.episodes[0];
if (!episode) { console.error(`storyboard.json 에 ${opt.episode}화가 없습니다.`); process.exit(1); }
const scriptEp = script?.episodes?.find(e => e.ep === episode.ep);

// 인물·소품 ID -> 이름
// ID 의 원본은 outline.json 이다. cast.json/art.json 의 배열 순서는 ID 순서와 다를 수 있다
// (예: cast 의 3번째 인물이 C03 이 아닐 수 있다). 순서로 추정하면 대사가 다른 인물에게 붙는다.
const pad = n => String(n).padStart(2, '0');
const charName = {};
for (const c of outline?.characters || []) if (c.id) charName[c.id] = c.name;
if (!Object.keys(charName).length) {
  (cast?.characters || []).forEach((c, i) => { charName[c.id || `C${pad(i + 1)}`] = c.name; });
  if ((cast?.characters || []).some(c => !c.id)) console.warn('주의: outline.json 이 없어 cast.json 순서로 인물 ID 를 추정했습니다. 대사 화자를 꼭 확인하세요.');
}
const propName = {};
for (const p of outline?.props || []) if (p.id) propName[p.id] = p.name;
if (!Object.keys(propName).length) (art?.props || []).forEach((p, i) => { propName[p.id || `P${pad(i + 1)}`] = p.name; });
const sceneName = {};
for (const s of outline?.locations || outline?.scenes || []) if (s.id && s.name) sceneName[s.id] = s.name;
if (!Object.keys(sceneName).length) (art?.scenes || []).forEach((s, i) => { sceneName[s.id || `L${pad(i + 1)}`] = s.name; });
// cast.json 에 없는 이름이 나오면 바로 알린다
const castNames = new Set((cast?.characters || []).map(c => c.name));
const unknown = Object.values(charName).filter(n => castNames.size && !castNames.has(n));
if (unknown.length) console.warn(`주의: outline.json 인물 ${unknown.join(', ')} 이(가) cast.json 에 없습니다.`);

const vertical = (sb.aspectRatio || '16:9') === '9:16';
const size = vertical ? { width: 720, height: 1280 } : { width: 1280, height: 720 };
const draft = vertical ? { width: 480, height: 832 } : { width: 832, height: 480 };

const SIZE_EN = { 'extreme-wide': 'extreme wide shot', wide: 'wide shot', full: 'full shot', medium: 'medium shot', 'medium-close': 'medium close-up', close: 'close-up', 'extreme-close': 'extreme close-up' };
const CAMERA_EN = { 'Static Shot': 'static camera', 'Push In': 'slow push in', 'Pull Out': 'slow pull out', 'Zoom In': 'zoom in', 'Zoom Out': 'zoom out', 'Pan Left': 'camera pans left', 'Pan Right': 'camera pans right', 'Truck Left': 'camera trucks left', 'Truck Right': 'camera trucks right', 'Tilt Up': 'camera tilts up', 'Tilt Down': 'camera tilts down', 'Pedestal Up': 'camera rises', 'Pedestal Down': 'camera lowers', 'Arc Shot': 'camera arcs around the subject', 'Tracking Shot': 'tracking shot following the subject', 'Shake Slightly': 'slight handheld shake', 'Shake Strongly': 'strong handheld shake', POV: 'point-of-view shot', 'Roll Clockwise': 'camera rolls clockwise', 'Roll Counterclockwise': 'camera rolls counterclockwise' };

const framesDir = path.resolve(opt.frames || path.join(work, 'frames'));
const outDir = path.join(work, 'wan');
await fs.mkdir(outDir, { recursive: true });
const relFromOut = p => posix(path.relative(outDir, p));

const shots = [];
const missing = [];
let total = 0;

for (const seg of episode.segments) {
  const scene = scriptEp?.scenes?.[(seg.sceneIndex || 1) - 1];
  for (const [ci, cut] of seg.cuts.entries()) {
    const k = ci + 1;
    const baseId = seg.cuts.length === 1 ? seg.id : `${seg.id}-c${k}`;
    const sec = Number(cut.seconds) || 4;
    total += sec;

    // 대사
    const dialogue = [];
    if (scene?.flow && Array.isArray(cut.beats)) {
      for (let b = cut.beats[0]; b <= cut.beats[1]; b++) {
        const beat = scene.flow[b - 1];
        if (beat?.line) dialogue.push({ speaker: charName[beat.speaker] || beat.speaker, speaker_id: beat.speaker, line: beat.line, delivery: beat.delivery, beat: b });
      }
    }

    // 키프레임
    let image, endImage, mode = 'i2v';
    if (Array.isArray(cut.flowFrames) && cut.flowFrames.length >= 2) {
      image = path.resolve(work, cut.flowFrames[0]);
      endImage = path.resolve(work, cut.flowFrames[1]);
      mode = 'flf2v';
    } else {
      image = path.join(framesDir, seg.id, `f${k}.png`);
    }
    const hasImage = await exists(image);
    if (!hasImage) {
      missing.push({ id: baseId, seg: seg.id, k, file: image, cut,
        chars: (cut.characters || []).map(c => charName[c] || c), props: (cut.props || []).map(p => propName[p] || p) });
    }

    const sizeEn = SIZE_EN[cut.size] || cut.size || '';
    const camEn = CAMERA_EN[cut.camera] || cut.camera || '';
    const characters = (cut.characters || []).map(id => ({ id, name: charName[id] || id }));
    const onScreen = new Set(characters.map(c => c.id));
    const talking = dialogue.length > 0 && dialogue.some(d => onScreen.has(d.speaker_id));
    const voiceover = dialogue.length > 0 && !talking;
    // 대사가 없는 컷·화면 밖 목소리 컷은 아무도 입을 움직이지 않게 한다
    const mouth = talking ? '' : characters.length ? ' Nobody speaks; everyone keeps their lips closed.' : '';
    const draftPrompt = `${[sizeEn, camEn].filter(Boolean).join(', ')}. ${cut.shot || cut.frame || ''}${mouth}`.trim();

    // 화면 안 화자의 대사 컷 -> InfiniteTalk(talk_run.mjs). 나누지 않고 한 번에, 길이는 대사 음성이 정한다.
    if (talking) {
      const speakers = [...new Set(dialogue.map(d => d.speaker_id))];
      const masks = {};
      if (characters.length > 1) for (const c of characters) masks[c.id] = '';
      shots.push({
        id: baseId,
        mode: 'talk',
        image: relFromOut(image),
        seconds: sec,
        prompt: draftPrompt,
        prompt_ko: cut.shot || '',
        segment: seg.id,
        cut: k,
        characters,
        dialogue,
        talk: {
          masks,
          ...(characters.length > 1 ? { _todo: `화면에 ${characters.length}명. 키프레임을 보고 인물별 위치(left/right/center/left-third/middle-third/right-third 또는 [x,y,w,h] 0~1 비율)를 적으세요. 화자: ${speakers.map(s => charName[s] || s).join(', ')}` } : {}),
        },
        ...(cut.editCue ? { edit_cue: cut.editCue } : {}),
        ...(!hasImage ? { needs_keyframe: true } : {}),
      });
      continue;
    }

    // 5초 초과 컷은 이어 붙이기
    const parts = Math.max(1, Math.ceil(sec / opt.maxClip - 1e-9));
    let left = sec;
    for (let p = 1; p <= parts; p++) {
      const partSec = Math.min(opt.maxClip, left);
      left -= partSec;
      const id = parts === 1 ? baseId : `${baseId}-p${p}`;
      const shot = {
        id,
        mode: p === 1 ? mode : 'i2v',
        image: p === 1 ? relFromOut(image) : `@last:${parts === 1 ? baseId : `${baseId}-p${p - 1}`}`,
        ...(p === 1 && endImage ? { end_image: relFromOut(endImage) } : {}),
        seconds: Math.round(partSec * 100) / 100,
        prompt: p === 1 ? draftPrompt : `${draftPrompt} Continue the same action smoothly from the first frame.`,
        prompt_ko: cut.shot || '',
        segment: seg.id,
        cut: k,
        ...(parts > 1 ? { part: `${p}/${parts}`, cut_seconds: sec } : {}),
        ...(characters.length ? { characters } : {}),
        ...(dialogue.length ? { dialogue } : {}),
        ...(voiceover ? { voiceover: true } : {}),
        ...(cut.editCue ? { edit_cue: cut.editCue } : {}),
        ...(p === 1 && !hasImage ? { needs_keyframe: true } : {}),
      };
      shots.push(shot);
    }
  }
}

const wfDir = path.resolve(here, '..', 'workflows');
const spec = {
  _readme: '이 파일은 storyboard_to_shots.mjs 가 만들었습니다. prompt 를 영어로 다듬은 뒤(prompt_ko 참고) wan_run.mjs 로 렌더하세요. needs_keyframe 컷은 키프레임 PNG 를 먼저 만드세요.',
  source: sb.source,
  episode: episode.ep,
  aspectRatio: sb.aspectRatio || '16:9',
  defaults: {
    mode: 'i2v',
    width: size.width,
    height: size.height,
    draft,
    fps: 16,
    seconds: 5,
    negative: 'blurry, low quality, distorted face, deformed hands, extra fingers, subtitles, text, watermark, static frame, morphing, flicker, sudden scene change',
    prompt_suffix: 'cinematic Korean drama look, natural motion, consistent face and outfit',
    out: '../clips/wan',
    audio_dir: '../audio',
    talk: {
      unet: 'wan2.1-i2v-14b-480p-Q4_K_M.gguf',
      lora: 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors',
      patch: 'wan2.1_infiniteTalk_multi_fp16.safetensors',
      audio_encoder: 'wav2vec2-chinese-base_fp16.safetensors',
      steps: 6,
    },
  },
  workflows: {
    i2v: { workflow: relFromOut(path.join(wfDir, 'i2v_api.json')) },
    flf2v: { workflow: relFromOut(path.join(wfDir, 'flf2v_api.json')) },
  },
  shots,
};
await fs.writeFile(path.join(outDir, 'shots.json'), JSON.stringify(spec, null, 2));

// 키프레임 준비 목록
const sheet = name => path.join(work, 'images', `${String(name).replace(/\s+/g, '-')}-sheet.png`);
const lines = [`# 키프레임 준비 · ${sb.source || ''} ${episode.ep}화`, '',
  `화면비 ${sb.aspectRatio || '16:9'} · 컷마다 첫 프레임 PNG 한 장 · 저장 위치 \`${posix(path.relative(work, framesDir))}/<세그먼트>/f<컷>.png\``, '',
  missing.length ? `아직 없는 키프레임 ${missing.length}장:` : '모든 키프레임이 준비되었습니다.', ''];
for (const m of missing) {
  const refs = [...m.chars, ...m.props].map(n => `\`${posix(path.relative(work, sheet(n)))}\``).join(', ');
  lines.push(`## ${m.id}  →  \`${posix(path.relative(work, m.file))}\``,
    `- 이미지 프롬프트: ${m.cut.frame || m.cut.shot || ''}`,
    `- 숏: ${m.cut.size || ''} · ${m.cut.camera || ''} · ${m.cut.lens || ''} · ${m.cut.cameraPosition || ''}`,
    refs ? `- 참조 설정화: ${refs}` : '- 참조 설정화: 없음',
    `- 끝에 붙일 문장: No text, no watermark, no borders — a single clean full-bleed frame.`, '');
}
await fs.writeFile(path.join(outDir, '키프레임-준비.md'), '\uFEFF' + lines.join('\n'));

// 목소리 설정 틀 (없을 때만)
const voicesPath = path.join(outDir, 'voices.json');
const speakerIds = [...new Set(shots.flatMap(s => (s.dialogue || []).map(d => d.speaker_id)))];
if (speakerIds.length && !(await exists(voicesPath))) {
  const v = { _readme: 'tts_run.mjs 입력. mode=design: 영어 description 으로 목소리를 만든다(대사별 delivery_en 으로 감정 지시). mode=clone: ref(음성 파일, 이 파일 기준 상대경로)과 ref_text(그 음성의 정확한 대사)로 같은 목소리를 유지한다.', language: 'Korean', seed: 42 };
  for (const id of speakerIds) {
    const c = (cast?.characters || []).find(x => x.name === charName[id]);
    v[id] = { name: charName[id] || id, mode: 'design', description: c?.voice?.prompt || `TODO: English voice description for ${charName[id] || id} (${c?.persona?.gender || ''} ${c?.persona?.ageRange || ''})`.trim() };
  }
  await fs.writeFile(voicesPath, JSON.stringify(v, null, 2));
}

const long = shots.filter(s => s.part).length;
const talks = shots.filter(s => s.mode === 'talk');
const needMask = talks.filter(s => s.talk?._todo).length;
console.log(`${episode.ep}화: 세그먼트 ${episode.segments.length}개, 콘티 컷 ${episode.segments.reduce((a, s) => a + s.cuts.length, 0)}개 (${Math.round(total)}초) -> 렌더 ${shots.length}개`);
if (long) console.log(`- ${opt.maxClip}초가 넘는 컷은 나눠서 앞 클립의 마지막 프레임에서 이어 만듭니다 (${long}개 조각).`);
console.log(`- 키프레임 ${missing.length ? `${missing.length}장 필요 -> wan/키프레임-준비.md` : '모두 준비됨'}`);
if (talks.length) console.log(`- 대사 컷 ${talks.length}개는 talk(립싱크)로 렌더합니다. 그중 ${needMask}개는 여러 명이 나와 화자 위치(talk.masks)를 적어야 합니다.`);
if (speakerIds.length) console.log(`- 목소리 설정: ${voicesPath}`);
console.log(`- 렌더 목록: ${path.join(outDir, 'shots.json')}`);
const sp = path.join(outDir, 'shots.json');
if (talks.length) {
  console.log(`- 다음: voices.json 채우기 -> node tts_run.mjs --shots "${sp}" -> 음성 듣고 고르기 -> 키프레임·영어 prompt·talk.masks -> node talk_run.mjs --shots "${sp}" -> node wan_run.mjs --shots "${sp}" --draft`);
} else {
  console.log(`- 다음: prompt 를 영어로 다듬고  node wan_run.mjs --shots "${sp}" --draft`);
}
