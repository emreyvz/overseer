#!/usr/bin/env bash
# Overseer - setup and launch (macOS / Linux)
set -e
cd "$(dirname "$0")"

echo
echo "  ================================================"
echo "     OVERSEER   -   setup and launch"
echo "  ================================================"
echo

# ---- 1. make sure uv (the Python toolchain) is installed ----
if ! command -v uv >/dev/null 2>&1; then
  echo "  [setup] Installing uv (one time)..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  echo "  ERROR: could not install uv automatically."
  echo "  Install it from https://github.com/astral-sh/uv and run this again."
  exit 1
fi

# ---- a server still running from last time keeps package files in use, so stop it first ----
if curl -fsS -m 15 -X POST http://127.0.0.1:8787/api/shutdown >/dev/null 2>&1; then
  echo "  [setup] Closed the Overseer that was already running."
  sleep 2
fi

echo "  [1/3] Installing Python dependencies (first run downloads a lot, please wait)..."
# ai-extras is plate reading; if it cannot be installed, go on without it
if ! uv sync --extra ai-extras && ! uv sync; then
  if ! uv run --no-sync python -c "import uvicorn, cv2, torch" >/dev/null 2>&1; then
    echo "  ERROR: dependency install failed. The reason is in the lines above."
    exit 1
  fi
  echo "  WARNING: could not update the dependencies, starting with the installed ones."
fi

# ---- fetch AI models (best effort; never blocks launch, optional parts skip) ----
echo "  [setup] Checking AI models (downloaded once; the app still runs if this is skipped)..."
uv run --no-sync python -m match.tools.export_models || true

run_in_browser() {
  echo "  [2/3] Opening the browser shortly..."
  ( sleep 5; open "http://127.0.0.1:8787" 2>/dev/null || xdg-open "http://127.0.0.1:8787" 2>/dev/null || true ) &
  echo "  [3/3] Starting Overseer at http://127.0.0.1:8787. Press Ctrl+C to stop it."
  uv run --no-sync python -m server
}

# ---- 2. Node present: full desktop app; otherwise: browser ----
if ! command -v npm >/dev/null 2>&1; then
  echo "  Node.js was not found, starting Overseer in your web browser instead."
  echo "  (Install Node.js from https://nodejs.org if you want the desktop window.)"
  run_in_browser
  exit 0
fi

echo "  [2/3] Building the interface..."
cd web
[ -d node_modules ] || npm install
[ -d node_modules/electron/dist ] || node node_modules/electron/install.js || true
if ! npm run build; then
  echo "  [setup] The build failed, updating its packages and trying once more..."
  npm install || true
  npm run build || true
fi
if [ ! -f dist/index.html ]; then
  echo "  ERROR: the interface could not be built. The reason is in the lines above."
  exit 1
fi

echo "  [3/3] Launching the Overseer desktop app..."
unset ELECTRON_RUN_AS_NODE   # set by some editors' terminals; it would start the app as plain Node
started=$SECONDS
if ! npm run electron; then
  # Some Linux systems have no display or refuse Electron's sandbox: the browser works there too.
  [ $((SECONDS - started)) -lt 10 ] || exit 1
  cd ..
  echo "  The desktop window could not start (the reason is above), using your web browser instead."
  run_in_browser
fi
