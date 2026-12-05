#!/usr/bin/env bash
set -u

case "${1:-}" in
  -h|--help) echo "Usage: $0"; exit 0 ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; exit 1 ;;
esac

PI_DIR="${PI_AGENT_DIR:-$HOME/.pi/agent}"
GEMINI_DIR="${GEMINI_DIR:-$HOME/.gemini}"
REPO=$(cd "$(dirname "$0")" && pwd)
fail=0

report() {
  if [[ "$1" == ok ]]; then echo "OK: $2"; else echo "FAIL: $2"; fail=1; fi
}

for src in "$REPO/pi/extensions/"*.ts; do
  name=$(basename "$src")
  if [[ -e "$PI_DIR/extensions/$name" ]]; then report ok "extension $name"; else report fail "extension $name missing"; fi
done

for f in "$PI_DIR/AGENTS.md" "$PI_DIR/delegation.md"; do
  if [[ -e "$f" ]]; then report ok "$f"; else report fail "$f missing"; fi
done
if [[ -e "$PI_DIR/model-prompts/claude.md" ]] && cmp -s "$PI_DIR/model-prompts/claude.md" "$PI_DIR/delegation.md"; then
  report ok "model-prompts/claude.md matches delegation.md"
else
  report fail "model-prompts/claude.md missing or differs from delegation.md"
fi

for src in "$REPO/pi/roles/"*.md; do
  name=$(basename "$src" .md)
  if [[ -r "$PI_DIR/roles/$name.md" ]]; then report ok "role $name"; else report fail "role $name not readable"; fi
  if [[ -d "$GEMINI_DIR/config/skills" ]]; then
    skill="$GEMINI_DIR/config/skills/$name/SKILL.md"
    if [[ -f "$skill" && ! -L "$skill" ]]; then
      report ok "skill $name"
    else
      report fail "skill $name ($skill — agy refuses symlinked skills)"
    fi
  fi
done

if [[ -e "$GEMINI_DIR/GEMINI.md" ]]; then
  if grep -qF "delegation.md" "$GEMINI_DIR/GEMINI.md"; then
    report ok "GEMINI.md references delegation.md"
  else
    report fail "GEMINI.md missing delegation.md reference"
  fi
fi

if command -v transcript-text >/dev/null 2>&1; then report ok "transcript-text"; else report fail "transcript-text not on PATH"; fi

if command -v jq >/dev/null 2>&1; then
  if [[ "$(jq -r '.cacheWarming // empty' "$PI_DIR/settings.json" 2>/dev/null)" == "off" ]]; then
    report ok "settings.json cacheWarming=off"
  else
    report fail "settings.json cacheWarming is not \"off\""
  fi
else
  echo "SKIP: jq not installed"
fi

if command -v pi >/dev/null 2>&1; then
  for src in "$REPO/pi/extensions/"*.ts; do
    name=$(basename "$src")
    if pi -ne -e "$PI_DIR/extensions/$name" --help >/dev/null 2>&1; then
      report ok "pi loads $name"
    else
      report fail "pi $name does not load"
    fi
  done
else
  echo "SKIP: pi not on PATH"
fi

exit "$fail"
