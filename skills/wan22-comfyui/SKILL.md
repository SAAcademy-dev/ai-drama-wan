---
name: wan22-comfyui
description: |
  AI 드라마 스킬(novel-storyboard)로 만든 콘티를 이 PC의 ComfyUI 로 컷별 영상으로 만든다.
  대사는 Qwen3-TTS 로 만들고, 대사 컷은 InfiniteTalk 로 화자 얼굴에만 립싱크한다(모두 상업 이용 가능 라이선스).
  경로가 "Wan 2.2 로컬" 이거나 사용자가 Wan, ComfyUI, 로컬 생성, 무료 생성, TTS, 립싱크를 요청할 때 사용한다.
triggers:
  - Wan 2.2
  - wan22
  - ComfyUI
  - 로컬 영상 생성
  - 내 컴퓨터로 영상
  - TTS
  - 립싱크
metadata:
  requires:
    bins:
      - node   # >= 18, npm 의존성 없음
---

# Wan 2.2 로컬 영상 생성 (ComfyUI) + 대사 립싱크

`{baseDir}` 은 이 파일이 있는 폴더다. 영상·음성 생성은 유료 서비스가 아니라 이 PC의 ComfyUI 에서 돈다(비용 없음, 대신 느림).

```
콘티 ─▶ storyboard_to_shots.mjs ─▶ wan/shots.json (talk 컷 / i2v 컷) + wan/voices.json + wan/키프레임-준비.md
  ─▶ voices.json 채우기 ─▶ tts_run.mjs (대사 음성) ─▶ 사용자 청취·테이크 선택
  ─▶ 키프레임 PNG ─▶ prompt 영어로 + talk.masks 채우기
  ─▶ talk_run.mjs (대사 컷, 립싱크) + wan_run.mjs --draft (나머지 컷) ─▶ 검수 ─▶ 합본
```

## 0. 환경과 준비

- 필요: NVIDIA GPU 12GB 이상, RAM 32GB 권장, Node.js 18+, ComfyUI(Desktop 권장, 0.49 이상에서 확인), FFmpeg. Windows + RTX 4070 SUPER 12GB 에서 확인했다. Mac 은 대사 컷·TTS 가 사실상 돌지 않는다.
- 스크립트는 ComfyUI 주소 `http://127.0.0.1:8000` 과 `8188` 을 자동으로 찾는다(다르면 `--url`).
- **처음 한 번**, 또는 노드·모델 오류가 나면 준비 상태를 확인한다:

```bash
node {baseDir}/scripts/setup_comfyui.mjs              # 확인만
node {baseDir}/scripts/setup_comfyui.mjs --install    # 빠진 확장 노드 설치 + 모델 다운로드 (최대 약 44GB + TTS 8.5GB)
```

  다운로드가 크므로 `--install` 은 사용자에게 용량을 알리고 실행한다. 일부만 필요하면 `--only i2v` / `talk` / `tts`.
- 커스텀 노드: **ComfyUI-GGUF**, **qwen3-tts-fast**(TTS). 나머지(InfiniteTalk, 오디오, 마스크)는 ComfyUI 기본 노드.
- 모델 목록과 다운로드 주소는 `{baseDir}/models.json`. ComfyUI 에셋 기능으로 올려 파일이 해시 이름이 된 경우도 스크립트가 원래 이름으로 찾는다.
  - i2v 컷: `wan2.2_i2v_high/low_noise_14B_Q4_K_M.gguf` + lightx2v rank32 + umt5 fp8 + wan_2.1_vae
  - talk 컷: `wan2.1-i2v-14b-480p-Q4_K_M.gguf` + `wan2.1_infiniteTalk_multi_fp16` + `wav2vec2-chinese-base_fp16` + lightx2v 480p rank64
  - TTS: Qwen3-TTS 1.7B VoiceDesign / Base (첫 실행 때 자동 다운로드)
- **라이선스: 상업 이용 가능한 것만 쓴다.** Wan 2.1/2.2, InfiniteTalk, Qwen3-TTS, lightx2v = Apache-2.0, wav2vec2-chinese-base = MIT. Higgs Audio, Fish Audio(S2/Drama) 같은 비상업·조건부 모델은 쓰지 않는다.
- 시간 감각(RTX 4070 SUPER 기준): i2v 480x832 5초 약 2분. talk 컷은 영상 1초에 약 1.5분(6초 대사 컷 약 9분). TTS 는 실시간보다 빠름.

시작 전에 ComfyUI 가 켜져 있는지 확인한다. 꺼져 있으면 사용자에게 ComfyUI 앱을 실행해 달라고 한 줄로 요청한다.

## 1. 콘티 -> 렌더 목록

```bash
node {baseDir}/scripts/storyboard_to_shots.mjs "output/<작품>" --episode 1
```

- **인물 ID 는 outline.json 이 기준이다.** cast.json 의 배열 순서는 ID 순서와 다를 수 있다(예: cast 의 3번째 인물이 C03 이 아닐 수 있다). 변환기가 outline.json 으로 매핑하고, 각 대사에 `speaker_id` 를 남긴다.
- 컷 종류
  - **talk**: 화면 안 인물이 말하는 컷. 나누지 않고 한 번에 렌더, 길이는 대사 음성이 정한다(콘티 `seconds` 는 참고).
  - **i2v / flf2v**: 대사 없는 컷, 화면 밖 목소리 컷(`voiceover: true`). prompt 에 "Nobody speaks; everyone keeps their lips closed." 가 붙는다. 5초 넘으면 `-p1`,`-p2` 로 이어 만든다.
- `wan/voices.json` 틀이 없으면 만들어진다.

## 2. 목소리 (voices.json) 와 TTS

```json
{ "language": "Korean", "seed": 42,
  "C01": { "name": "인물A", "mode": "clone", "ref": "../voices/C01_ref.wav", "ref_text": "그 음성의 정확한 대사" },
  "C03": { "name": "인물B", "mode": "design", "description": "A Korean man in his early sixties, deep low male bass voice, calm and commanding, Seoul standard accent, slow weighty pace." } }
```

- `clone`: 기존 음성(예: 이전에 만든 클립의 그 배역 대사 3~10초)을 이어받는다. 목소리가 줄마다 일정하다. ref_text 가 틀리면 품질이 떨어진다.
- `design`: 영어 설명으로 목소리를 만든다. 대사별 `delivery_en`(영어 연기 지시, shots.json 의 dialogue 에 에이전트가 추가)이 감정에 반영된다. 줄마다 목소리가 조금씩 달라질 수 있으므로, 마음에 드는 한 줄을 ref 로 삼아 `clone` 으로 바꾸면 고정된다.
- 남성 목소리는 description 에 `male`, `baritone/bass` 를 분명히 쓴다.

```bash
node {baseDir}/scripts/tts_run.mjs --shots "output/<작품>/wan/shots.json" --takes 2
```

- 결과: `audio/lines/<세그먼트>-b<비트>-<인물ID>.tN.flac`, `audio/lines.json`(`selected` 가 영상에 들어갈 테이크).
- **사용자가 직접 듣고 고르게 한다.** 어색한 줄은 seed/설명을 바꿔 `--force --only <컷>` 으로 다시 만든다. TTS 가 부자연스러우면 영상 렌더로 넘어가지 않는다.
- tts_run 은 끝날 때 TTS 모델을 GPU 에서 내린다(안 내리면 영상 렌더가 GPU 를 못 써서 수십 배 느려진다).

## 3. 키프레임, prompt, 화자 영역

- 키프레임: `wan/키프레임-준비.md` 목록대로 `frames/<세그먼트>/f<컷>.png`. 대사 컷 키프레임은 **화자의 얼굴과 입이 잘 보이게**(옆얼굴·가림·뒷모습 피함), 인물끼리 화면에서 겹치지 않게 만든다.
- prompt 는 에이전트가 영어로 다시 쓴다: `<shot size>, <camera>. <보이는 특징으로 인물> <한 동작> <표정>.` 대사 문장은 넣지 않는다. talk 컷은 화자가 말하는 모습과 듣는 사람의 반응을 쓴다.
- **talk.masks (여러 명이 나오는 talk 컷 필수)**: 키프레임을 보고 인물 ID 별 위치를 적는다. `left`, `right`, `center`, `left-third`, `middle-third`, `right-third`, `top`, `bottom`, 또는 `[x, y, w, h]`(0~1 비율), 또는 흰색=영역인 마스크 PNG 경로. 영역끼리 겹치지 않게 한다. 다 채웠으면 `_todo` 를 지운다.

## 4. 화자 묶기 규칙 (A 입에 B 목소리가 나오지 않게)

talk_run.mjs 가 렌더 전에 검사하고, 어기면 그 컷을 렌더하지 않는다.

1. 대사의 화자는 `speaker_id` 로만 판단한다(이름·순서 추정 금지).
2. 화자 음성은 **화자 영역에만**, 나머지 인물 영역에는 **무음**을 묶는다(InfiniteTalk two_speakers 모드). 화면에 혼자면 single 모드.
3. 화자가 화면에 없으면 립싱크하지 않는다 → i2v 로 입 다문 영상 + 편집에서 음성.
4. 한 컷 화자는 최대 2명, 순서는 A→B 까지. A→B→A 이거나 3명이면 콘티 컷을 나눈다.
5. 렌더 후 검수: 화자 입은 대사에 맞춰 움직이고, **듣는 인물의 입은 다물어져 있어야 한다.** 듣는 인물 입이 움직이면 영역을 더 좁히거나(얼굴 위주 `[x,y,w,h]`), 키프레임에서 인물 간격을 벌린다.

## 5. 렌더

```bash
# 대사 컷 검사만 (ComfyUI 호출 없음): 화자 / 입 다무는 인물 / 영역 출력
node {baseDir}/scripts/talk_run.mjs --shots "output/<작품>/wan/shots.json" --dry-run
# 대사 컷 렌더 (480p, 25fps, 대사 음성 포함 mp4)
node {baseDir}/scripts/talk_run.mjs --shots "output/<작품>/wan/shots.json" --only E01-01
# 나머지 컷 (talk 컷은 자동으로 건너뜀)
node {baseDir}/scripts/wan_run.mjs --shots "output/<작품>/wan/shots.json" --draft
```

- 결과: `clips/wan/<id>.mp4`, `manifest.json`(talk 컷은 speakers/listeners 기록). 이미 만든 컷은 건너뛴다(`--overwrite` 로 다시).
- 오래 걸리므로 백그라운드로 실행하고 manifest 로 진행을 확인한다. TTS 와 영상 렌더를 동시에 돌리지 않는다(GPU 12GB).
- 마음에 든 i2v 테이크는 manifest 의 seed 를 shots.json 의 `seed` 에 적어 재현한다.

## 6. 검수와 합본

- 컷마다 콘티(`frame`, `shot`, `editCue`)와 대조: 얼굴·의상 유지, 동작, 카메라, 손, 그리고 4-5번 입 모양 규칙.
- 합본은 저장소의 `scripts/join-clips.mjs` (ai-dramaskill 저장소의 것, FFmpeg 필요). talk 컷은 음성이 들어 있고 25fps 지만 합본이 24fps 로 맞춘다. i2v 컷은 무음 트랙으로 붙는다.
- 화면 밖 목소리(`voiceover`) 대사는 tts_run 으로 만든 음성을 편집에서 해당 컷 위에 얹는다.

## 7. 문제 해결

| 증상 | 조치 |
|---|---|
| `ComfyUI 에 연결할 수 없습니다` | ComfyUI 앱 실행. 다른 포트면 `--url http://127.0.0.1:<포트>` |
| 노드 없음 (UnetLoaderGGUF / Qwen3TTSFast*) | `setup_comfyui.mjs --install`, 안 되면 ComfyUI 확장 관리에서 직접 설치 후 재시작 |
| `value not in list` (모델 이름) | 모델 없음. `setup_comfyui.mjs` 로 확인·설치, 모델을 넣은 뒤 ComfyUI 재시작 |
| `ffmpeg 를 찾을 수 없습니다` | Windows `winget install Gyan.FFmpeg`, macOS `brew install ffmpeg` 후 터미널 다시 열기 |
| talk 컷이 몇 분째 첫 스텝에서 안 넘어감 | GPU 가 다른 모델(TTS 등)에 잡혀 있음. ComfyUI 메뉴의 모델 언로드 또는 `POST /free`, 그래도 안 되면 ComfyUI 재시작 |
| 듣는 인물의 입도 움직임 | 마스크를 얼굴 위주로 좁히기, 인물 간격 넓은 키프레임, prompt 에 listener 입 다묾 명시 |
| 입 모양이 늦거나 뭉개짐 | 화자 얼굴이 작거나 옆모습. 미디엄 클로즈업 이상 키프레임 |
| CUDA out of memory | 다른 GPU 프로그램 종료, i2v 는 `--draft` |
| 인물이 바뀜 / 얼굴이 무너짐 | 키프레임 품질 확인, 동작을 더 작게, seed 바꿔 재생성 |
