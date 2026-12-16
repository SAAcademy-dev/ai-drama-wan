# 변경 기록

## 0.1.0 (2026-12-15)

첫 공개.

- `wan22-comfyui` 스킬: ai-dramaskill 콘티를 ComfyUI + Wan 2.2 로 렌더
  - `storyboard_to_shots.mjs`: 콘티 → 렌더 목록. 대사 컷(talk)과 일반 컷(i2v/flf2v) 구분, 5초 초과 컷 이어 만들기, 키프레임 준비 목록, 목소리 설정 틀
  - `tts_run.mjs`: Qwen3-TTS 로 대사 음성 생성 (목소리 설계 / 복제, 여러 테이크)
  - `talk_run.mjs`: InfiniteTalk 로 화자 얼굴에만 립싱크, 렌더 전 화자·영역 검사
  - `wan_run.mjs`: Wan 2.2 일반 컷 렌더 (시안/본 해상도, 이어 만들기)
  - `setup_comfyui.mjs`: 확장 노드·모델·FFmpeg 확인과 자동 설치
- 인물 ID 를 `outline.json` 기준으로 매칭 (cast.json 순서로 추정하면 대사가 다른 인물에게 붙는 문제 방지)
- `install.sh` / `install.ps1`: Claude Code·Codex 스킬 폴더 연결
