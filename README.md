# ai-dramaskill-wan

[ai-dramaskill](https://github.com/yunho0000/ai-dramaskill)로 만든 숏드라마 콘티를 **내 PC에서 무료로** 영상까지 만드는 추가 스킬입니다.
유료 영상 서비스 대신 ComfyUI에서 Wan 2.2로 컷을 만들고, 대사는 로컬 TTS로 만든 뒤 **말하는 사람의 입에만** 립싱크합니다.

- **일반 컷**: Wan 2.2 이미지→영상. 5초가 넘는 컷은 앞 클립의 마지막 프레임에서 이어 만듭니다.
- **대사 음성**: Qwen3-TTS. 영어 설명으로 목소리를 만들거나, 짧은 음성으로 같은 목소리를 이어받습니다.
- **대사 컷**: InfiniteTalk. 화자 얼굴 영역에는 그 사람의 음성을, 다른 인물 영역에는 무음을 묶어 *A의 입이 움직이는데 B의 목소리가 나오는* 일을 막습니다.
- 쓰는 모델은 모두 **상업 이용 가능한 라이선스**입니다(아래 표).

> 이용료는 없지만 느립니다. RTX 4070 SUPER 기준 일반 컷 5초 약 2분, 대사 컷은 영상 1초에 약 1.5분.

## 필요한 것

| 항목 | 조건 |
|---|---|
| GPU | **NVIDIA 12GB 이상** (Windows + RTX 4070 SUPER 12GB에서 확인). Mac은 대사 컷·TTS가 사실상 돌지 않습니다. |
| RAM / 디스크 | RAM 32GB 권장, 모델용 여유 공간 약 55GB |
| 프로그램 | [ComfyUI Desktop](https://www.comfy.org/download), [Node.js LTS](https://nodejs.org/en/download) 18+, FFmpeg |
| 함께 쓰는 키트 | [ai-dramaskill](https://github.com/yunho0000/ai-dramaskill) (대본·인물·콘티와 합본 스크립트) |

## 설치

1. **ai-dramaskill**을 설치합니다(그 저장소의 안내대로).
2. **ComfyUI Desktop**을 설치하고 한 번 실행해 둡니다.
3. **FFmpeg**: Windows는 `winget install Gyan.FFmpeg`, macOS는 `brew install ffmpeg`. 설치 후 터미널을 다시 엽니다.
4. 이 저장소를 받고 스킬을 연결합니다.

   ```bash
   git clone https://github.com/yunho0000/ai-dramaskill-wan.git
   cd ai-dramaskill-wan
   ./scripts/install.sh                                   # macOS / Linux / Git Bash
   ```

   ```powershell
   .\scripts\install.ps1                                  # Windows PowerShell
   .\scripts\install.ps1 -Project "C:\...\ai-dramaskill"  # ai-dramaskill 폴더 안에만 연결하고 싶을 때
   ```

   복사가 아니라 연결이라서 `git pull` 하면 바로 반영됩니다. 제거는 `-Uninstall` / `--uninstall`.

5. ComfyUI를 켠 상태에서 확장 노드와 모델을 준비합니다. 처음에는 약 44GB를 받습니다(대사 음성 모델 약 8.5GB는 첫 사용 때 자동으로 받음).

   ```bash
   node skills/wan22-comfyui/scripts/setup_comfyui.mjs            # 확인만
   node skills/wan22-comfyui/scripts/setup_comfyui.mjs --install  # 빠진 것 설치
   ```

   일부만 쓰려면 `--only i2v`(일반 컷), `--only talk,tts`(대사 컷과 음성). 모델 폴더를 직접 정하려면 `--models-dir "<ComfyUI>/models"`.

6. (선택) ai-dramaskill의 `CLAUDE.md`(Codex는 `AGENTS.md`)에 [docs/CLAUDE-snippet.md](docs/CLAUDE-snippet.md) 내용을 붙이면, 영상 경로를 물을 때 "Wan 2.2 로컬"이 선택지로 나옵니다. 붙이지 않아도 "Wan 2.2 로컬로 만들어줘"라고 하면 스킬이 쓰입니다.

## 사용법

ai-dramaskill 폴더를 Claude Code나 Codex로 열고, 콘티까지 만든 작품에 대해 이렇게 말합니다.

> 이 작품 1화를 Wan 2.2 로컬로 만들어줘

에이전트가 [스킬 문서](skills/wan22-comfyui/SKILL.md) 순서대로 진행합니다.

```
콘티 → 렌더 목록(대사 컷 / 일반 컷) → 배역 목소리 설정 → 대사 음성 생성 → 직접 듣고 고르기
→ 키프레임 준비 → 영어 프롬프트·화자 위치 → 대사 컷 립싱크 + 일반 컷 렌더 → 검수 → 합본
```

직접 실행할 때의 명령은 다음과 같습니다(`<작품>`은 ai-dramaskill의 `output/<작품 이름>`).

```bash
S=skills/wan22-comfyui/scripts
node $S/storyboard_to_shots.mjs "<작품>" --episode 1        # wan/shots.json, wan/voices.json, wan/키프레임-준비.md
node $S/tts_run.mjs   --shots "<작품>/wan/shots.json" --takes 2
node $S/talk_run.mjs  --shots "<작품>/wan/shots.json" --dry-run   # 화자·입 다무는 인물·영역 검사
node $S/talk_run.mjs  --shots "<작품>/wan/shots.json"
node $S/wan_run.mjs   --shots "<작품>/wan/shots.json" --draft
```

## 대사 컷 규칙

렌더 전에 `talk_run.mjs`가 검사하고, 어긋나면 그 컷은 렌더하지 않습니다.

- 화자는 이름이나 순서가 아니라 `outline.json`의 인물 ID로만 매칭합니다.
- 여러 명이 나오는 대사 컷은 인물별 화면 위치(`talk.masks`: `left`, `right`, `[x,y,w,h]` 등)가 있어야 합니다.
- 화자가 화면 밖이면 립싱크하지 않고 입을 다문 영상에 음성을 얹습니다.
- 한 컷의 화자는 2명까지, 순서는 A→B까지입니다. A→B→A는 컷을 나눕니다.

## 사용 모델과 라이선스

| 용도 | 모델 | 라이선스 |
|---|---|---|
| 일반 컷 | Wan 2.2 I2V A14B (GGUF Q4_K_M), lightx2v LoRA | Apache-2.0 |
| 대사 컷 | Wan 2.1 I2V 14B 480P (GGUF), InfiniteTalk multi | Apache-2.0 |
| 음성 특징 | chinese-wav2vec2-base | MIT |
| 텍스트 인코더 / VAE | umT5-XXL fp8, Wan 2.1 VAE | Apache-2.0 |
| 대사 음성 | Qwen3-TTS 1.7B (VoiceDesign, Base) | Apache-2.0 |
| ComfyUI 확장 | ComfyUI-GGUF, qwen3-tts-fast | Apache-2.0 |

모델 파일은 이 저장소에 들어 있지 않고, 설치 스크립트가 Hugging Face에서 받습니다. 목록과 주소는 [models.json](skills/wan22-comfyui/models.json).

목소리 복제는 본인 동의를 받은 목소리나 사용 권리가 있는 음성만 원본으로 쓰세요. 다른 서비스로 만든 음성을 원본으로 쓸 때는 그 서비스의 약관을 확인하세요.

## 한계

- 대사 컷은 480p(세로 480x832)로 나옵니다. 다른 서비스로 만든 720p 클립과 섞으면 화질 차이가 날 수 있습니다.
- 컷마다 첫 장면(키프레임) 이미지는 따로 준비해야 합니다.
- Windows에서만 처음부터 끝까지 확인했습니다.

## 라이선스

Apache License 2.0. [LICENSE](LICENSE), [NOTICE](NOTICE)를 보세요.
