#!/usr/bin/env bash
# 이 저장소의 스킬을 Claude Code 및/또는 codex 의 skills 폴더에 심볼릭 링크로 연결합니다.
# 복사가 아니라 링크라서 git pull 하면 바로 반영됩니다. (ai-dramaskill 의 install.sh 와 같은 방식)
#
#   ./scripts/install.sh                         감지된 모든 에이전트에 설치 (~/.claude, ~/.codex)
#   ./scripts/install.sh --claude                Claude Code 에만
#   ./scripts/install.sh --codex                 codex 에만
#   ./scripts/install.sh --project <폴더>        그 폴더(예: ai-dramaskill)의 .claude/skills, .agents/skills 에
#   ./scripts/install.sh --uninstall             링크 제거
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILLS_DIR="$REPO/skills"

targets=()
uninstall=0
while [ $# -gt 0 ]; do
  case "$1" in
    --claude)    targets+=("$HOME/.claude/skills") ;;
    --codex)     targets+=("$HOME/.codex/skills") ;;
    --project)   shift; [ -d "${1:-}" ] || { echo "--project 폴더가 없습니다: ${1:-}" >&2; exit 1; }
                 p="$(cd "$1" && pwd)"; targets+=("$p/.claude/skills" "$p/.agents/skills") ;;
    --uninstall) uninstall=1 ;;
    -h|--help)   sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)           echo "알 수 없는 옵션 $1" >&2; exit 1 ;;
  esac
  shift
done

if [ ${#targets[@]} -eq 0 ]; then
  [ -d "$HOME/.claude" ] && targets+=("$HOME/.claude/skills")
  [ -d "$HOME/.codex" ] && targets+=("$HOME/.codex/skills")
fi
if [ ${#targets[@]} -eq 0 ]; then
  echo "~/.claude 나 ~/.codex 를 찾지 못했어요. --claude, --codex 또는 --project <폴더> 를 지정해 보세요" >&2
  exit 1
fi

for target in "${targets[@]}"; do
  mkdir -p "$target"
  for d in "$SKILLS_DIR"/*/; do
    [ -f "$d/SKILL.md" ] || continue
    name="$(basename "$d")"
    src="$SKILLS_DIR/$name"
    dst="$target/$name"
    if [ "$uninstall" -eq 1 ]; then
      if [ -L "$dst" ]; then rm "$dst"; echo "− $dst"; fi
      continue
    fi
    if [ -e "$dst" ] && [ ! -L "$dst" ]; then
      echo "✗ $dst 이(가) 이미 있고 링크가 아니라서 건너뜁니다 (직접 지우고 다시 실행하세요)" >&2
      continue
    fi
    ln -sfn "$src" "$dst"
    echo "✓ $dst → $src"
  done
done

[ "$uninstall" -eq 1 ] || echo "다음: ComfyUI 를 켠 뒤  node \"$SKILLS_DIR/wan22-comfyui/scripts/setup_comfyui.mjs\" --install"
