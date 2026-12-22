#!/usr/bin/env bash
# Isolated, disposable staging. No Compose, release CLI, .env, database or provider client.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
root=$PWD
: "${PHASE3_MODULES:?Set PHASE3_MODULES to the isolated pilot node_modules directory}"
python_bin=$(command -v python3)
node_bin=$(command -v node)
assets=$(mktemp -d)
trap 'rm -rf -- "$assets"' EXIT
env -i PATH="$PATH" NODE_PATH="$PHASE3_MODULES" "$node_bin" \
  apps/web/formatting-pilot/build.mjs "$assets"
case "${1:-serve}" in
  serve)
    shift || true
    cd "$root/services/document-engine"
    env -i PATH="$PATH" LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 \
      "$python_bin" phase3_stage.py "$assets" "$@"
    ;;
  test)
    env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 PHASE3_PYTHON="$python_bin" \
      "$node_bin" qa/phase3-stage.mjs "$assets"
    ;;
  *) echo "Use serve or test" >&2; exit 2 ;;
esac
