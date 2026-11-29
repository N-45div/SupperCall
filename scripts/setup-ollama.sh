#!/usr/bin/env bash
# Run an open model on the Sprite itself, so transcripts and photos are read
# there and never leave the machine (src/ollama.js uses it before Ollama Cloud).
#
#   sprite exec -- bash -c 'cd ~/supper-call && bash scripts/setup-ollama.sh'
#
# Installs Ollama into ~/.local/ollama, runs it as the Sprite service "ollama"
# on 127.0.0.1:11434 (restarted whenever the Sprite wakes), and pulls the model.
# Needs about 6 GB of disk. Safe to re-run.
set -euo pipefail
VERSION=${OLLAMA_VERSION:-v0.40.19}
MODEL=${OLLAMA_LOCAL_MODEL:-gemma4:e2b-it-qat}
DEST=/home/sprite/.local/ollama

if ! command -v zstd >/dev/null; then
  echo "• installing zstd (apt)"
  sudo apt-get install -y -qq zstd >/dev/null 2>&1 || { sudo apt-get update -qq >/dev/null && sudo apt-get install -y -qq zstd >/dev/null; }
fi

if [ ! -x "$DEST/bin/ollama" ]; then
  echo "• downloading ollama $VERSION"
  curl -fsSL -o /tmp/ollama.tar.zst "https://github.com/ollama/ollama/releases/download/$VERSION/ollama-linux-amd64.tar.zst"
  mkdir -p "$DEST"
  tar --zstd -xf /tmp/ollama.tar.zst -C "$DEST"
  rm -f /tmp/ollama.tar.zst
fi
"$DEST/bin/ollama" --version 2>/dev/null | tail -1

if ! sprite-env services get ollama >/dev/null 2>&1; then
  echo "• creating the ollama service"
  sprite-env services create ollama --cmd "$DEST/bin/ollama" --args serve \
    --env "OLLAMA_HOST=127.0.0.1:11434,OLLAMA_MODELS=/home/sprite/.ollama/models,OLLAMA_KEEP_ALIVE=30m,HOME=/home/sprite" --no-stream
fi
for _ in $(seq 1 30); do curl -sf localhost:11434/api/version >/dev/null && break; sleep 1; done

echo "• pulling $MODEL"
"$DEST/bin/ollama" pull "$MODEL" 2>&1 | tr '\r' '\n' | grep -v "pulling .*%" | tail -3
"$DEST/bin/ollama" list
echo "✓ done"
