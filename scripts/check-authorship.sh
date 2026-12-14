#!/bin/bash
# check-authorship.sh - Detecta firmas automáticas de herramientas de IA
# (trailers Co-Authored-By, correos noreply o pies de página generados) en:
#   1. los archivos versionados del repositorio;
#   2. los mensajes de commit desde <base> hasta HEAD (si se indica <base>);
#   3. un archivo de mensaje de commit (--message-file), para usarlo como hook.
#
# No modifica nada: solo informa y devuelve código 1 si encuentra coincidencias.
#
# Uso:
#   ./scripts/check-authorship.sh                 # archivos versionados
#   ./scripts/check-authorship.sh origin/main     # + commits desde origin/main
#   ./scripts/check-authorship.sh --message-file .git/COMMIT_EDITMSG
#
# Hook local opcional (rechaza el commit antes de crearlo):
#   ln -sf ../../scripts/hooks/commit-msg .git/hooks/commit-msg

set -uo pipefail

SELF="scripts/check-authorship.sh"
PATTERN='(co-authored-by:.*(claude|anthropic|copilot|chatgpt|openai))|(noreply@anthropic\.com)|(generated with \[?(claude|chatgpt))'

if [ "${1:-}" = "--message-file" ]; then
  if grep -inE "$PATTERN" "$2"; then
    echo "ERROR: el mensaje de commit contiene una firma automática de una herramienta de IA." >&2
    exit 1
  fi
  exit 0
fi

cd "$(git rev-parse --show-toplevel)" || exit 2
found=0

echo "== Archivos versionados"
if git grep -inE "$PATTERN" -- . ":(exclude)$SELF" ":(exclude)scripts/hooks/commit-msg"; then
  found=1
else
  echo "   sin coincidencias"
fi

BASE="${1:-}"
if [ -n "$BASE" ] && [ "$BASE" != "0000000000000000000000000000000000000000" ] \
   && git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null; then
  echo "== Mensajes de commit ($BASE..HEAD)"
  if git log --format='%H%n%B' "$BASE..HEAD" | grep -inE "$PATTERN"; then
    found=1
  else
    echo "   sin coincidencias"
  fi
fi

if [ "$found" -eq 1 ]; then
  echo "ERROR: se encontraron firmas automáticas de herramientas de IA." >&2
  exit 1
fi
echo "OK: sin firmas automáticas."
