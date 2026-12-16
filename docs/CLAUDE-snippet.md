# ai-dramaskill CLAUDE.md / AGENTS.md 에 붙일 내용

ai-dramaskill 폴더의 `CLAUDE.md`(Codex 는 `AGENTS.md`)에 아래 블록을 붙이면, 영상 경로를 물을 때 "Wan 2.2 로컬"이 선택지로 나옵니다.

```markdown
## Wan 2.2 로컬 경로 (이 PC의 ComfyUI)

영상 경로는 Google Flow, Higgsfield 외에 **Wan 2.2 로컬**을 선택할 수 있습니다. 사용자가 Wan, ComfyUI, 로컬, 무료 생성을 말하면 이 경로입니다. 경로를 물을 때는 "Google Flow, Higgsfield, Wan 2.2 로컬 중 어디로 만들까요?"라고 묻고, 선택하면 작품 폴더의 `제작요청.md`에 `경로: Wan 2.2 로컬`로 기록합니다.

- 대본·인물·미술·동선·콘티까지는 기존 스킬 그대로 진행합니다. 콘티를 Wan 길이에 맞춰 다시 나누지 않습니다.
- 콘티 검증 후에는 `wan22-comfyui` 스킬의 SKILL.md를 읽고 그 순서(준비 확인 → 렌더 목록 → 목소리·TTS → 사용자 청취 → 키프레임 → 영어 프롬프트·화자 영역 → 대사 컷 립싱크 + 나머지 시안 렌더 → 검수 → 합본)를 따릅니다.
- 대사는 Qwen3-TTS(로컬)로 만들고, 대사 컷은 InfiniteTalk로 화자 얼굴에만 입을 맞춥니다. 듣는 인물의 입은 다문 상태여야 합니다. 화자는 이름이 아니라 `outline.json`의 인물 ID로만 매칭합니다.
- 상업 이용 가능한 라이선스의 모델만 씁니다(비상업 TTS·영상 모델을 추가하지 않습니다).
- 생성은 무료지만 느립니다(시안 컷당 수 분). 오래 걸리는 렌더는 백그라운드로 돌리고 `clips/wan/manifest.json`으로 진행을 확인합니다.
- 첫 안내 문장: Wan 2.2 로컬을 골랐을 때 · ComfyUI 앱을 켜 두세요. 컷마다 키프레임을 준비한 뒤 이 PC에서 영상을 만듭니다.
```
