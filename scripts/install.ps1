<#
이 저장소의 스킬을 Claude Code 및/또는 codex 의 skills 폴더에 연결합니다 (Windows).
관리자 권한이 필요 없는 디렉터리 연결(junction)을 써서, git pull 하면 바로 반영됩니다.

  .\scripts\install.ps1                        감지된 모든 에이전트에 설치 (~\.claude, ~\.codex)
  .\scripts\install.ps1 -Claude                Claude Code 에만
  .\scripts\install.ps1 -Codex                 codex 에만
  .\scripts\install.ps1 -Project <폴더>        그 폴더(예: ai-dramaskill)의 .claude\skills, .agents\skills 에
  .\scripts\install.ps1 -Uninstall             연결 제거

실행이 막히면:  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
#>
param(
  [switch]$Claude,
  [switch]$Codex,
  [string]$Project,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$skillsDir = Join-Path $repo 'skills'

$targets = @()
if ($Claude) { $targets += Join-Path $HOME '.claude\skills' }
if ($Codex) { $targets += Join-Path $HOME '.codex\skills' }
if ($Project) {
  if (-not (Test-Path $Project -PathType Container)) { Write-Error "-Project 폴더가 없습니다: $Project" }
  $p = (Resolve-Path $Project).Path
  $targets += (Join-Path $p '.claude\skills'), (Join-Path $p '.agents\skills')
}
if ($targets.Count -eq 0) {
  if (Test-Path (Join-Path $HOME '.claude')) { $targets += Join-Path $HOME '.claude\skills' }
  if (Test-Path (Join-Path $HOME '.codex')) { $targets += Join-Path $HOME '.codex\skills' }
}
if ($targets.Count -eq 0) { Write-Error '~\.claude 나 ~\.codex 를 찾지 못했어요. -Claude, -Codex 또는 -Project <폴더> 를 지정해 보세요' }

$skills = Get-ChildItem $skillsDir -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') }
foreach ($target in $targets) {
  New-Item -ItemType Directory -Force $target | Out-Null
  foreach ($s in $skills) {
    $dst = Join-Path $target $s.Name
    $item = Get-Item $dst -Force -ErrorAction SilentlyContinue
    $isLink = $item -and $item.LinkType
    if ($Uninstall) {
      if ($isLink) { $item.Delete(); Write-Host "- $dst" }
      continue
    }
    if ($item -and -not $isLink) { Write-Warning "$dst 이(가) 이미 있고 연결이 아니라서 건너뜁니다 (직접 지우고 다시 실행하세요)"; continue }
    if ($isLink) { $item.Delete() }
    New-Item -ItemType Junction -Path $dst -Target $s.FullName | Out-Null
    Write-Host "✓ $dst -> $($s.FullName)"
  }
}
if (-not $Uninstall) {
  Write-Host ''
  Write-Host "다음: ComfyUI 를 켠 뒤  node `"$skillsDir\wan22-comfyui\scripts\setup_comfyui.mjs`" --install"
}
