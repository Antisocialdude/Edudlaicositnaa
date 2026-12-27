#!/usr/bin/env bash
# Zero-friction installer & updater for GuruBox (Stremio/Nuvio addon) on Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/Antisocialdude/Edudlaicositnaa/main/scripts/install-linux.sh | bash
#
# Runs the addon on THIS machine (your residential IP — the IP providers accept),
# starts a free Cloudflare Quick Tunnel (HTTPS) so Nuvio/Stremio on your phone
# can reach it from anywhere, and prints a ready-to-paste manifest URL.
#
# Optional environment knobs:
#   ADDON_PORT       Port to run on (default 3000, or PORT= from existing .env)
#   ADDON_DIR        Install folder (default ~/gurubox-addon, or the repo folder
#                    when run from a local clone)
#   ADDON_REPO       GitHub "owner/repo" to download (default Antisocialdude/Edudlaicositnaa)
#   DISABLE_TUNNEL=1 Skip the Cloudflare HTTPS tunnel (LAN/local URLs only)
#   UPDATE_TUNNEL=1  Force re-download of cloudflared
set -euo pipefail

REPO="${ADDON_REPO:-Antisocialdude/Edudlaicositnaa}"
BRANCH="main"
ENABLE_TUNNEL=1
[ "${DISABLE_TUNNEL:-}" = "1" ] && ENABLE_TUNNEL=0

# If run from a local clone, install in place.
LOCAL_CHECKOUT=""
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-/dev/null}")" 2>/dev/null && pwd || true)"
for cand in "$SCRIPT_DIR" "$(dirname "$SCRIPT_DIR")"; do
  if [ -n "$cand" ] && [ -f "$cand/package.json" ]; then LOCAL_CHECKOUT="$cand"; break; fi
done

if [ -n "${ADDON_DIR:-}" ]; then
  INSTALL_DIR="$ADDON_DIR"; MANAGED=0
elif [ -n "$LOCAL_CHECKOUT" ]; then
  INSTALL_DIR="$LOCAL_CHECKOUT"; MANAGED=0
else
  INSTALL_DIR="$HOME/gurubox-addon"; MANAGED=1
fi

ENV_PATH="$INSTALL_DIR/.env"
LOG_PATH="$INSTALL_DIR/addon.log"
ERR_LOG_PATH="$INSTALL_DIR/addon.err.log"
TUNNEL_LOG_PATH="$INSTALL_DIR/tunnel.log"
TUNNEL_ERR_PATH="$INSTALL_DIR/tunnel.err.log"
CLOUDFLARED_PATH="$INSTALL_DIR/cloudflared"

# Effective port: explicit env > existing .env > 3000
PORT=3000
if [ -n "${ADDON_PORT:-}" ]; then
  PORT="$ADDON_PORT"
elif [ -f "$ENV_PATH" ]; then
  parsed_port="$(grep -E '^PORT=[0-9]+' "$ENV_PATH" | head -n1 | cut -d= -f2 || true)"
  [ -n "$parsed_port" ] && PORT="$parsed_port"
fi

info()  { printf '\033[36m[*] %s\033[0m\n' "$*"; }
ok()    { printf '\033[32m[OK] %s\033[0m\n' "$*"; }
warn()  { printf '\033[33m[!] %s\033[0m\n' "$*"; }
die()   { printf '\033[31m[!] %s\033[0m\n' "$*"; exit 1; }

gen_secret() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32;
  else od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; fi
}

stop_old() {
  # Previous GuruBox server on our port.
  if command -v fuser >/dev/null 2>&1; then
    fuser -k "${PORT}/tcp" >/dev/null 2>&1 || true
  fi
  # Our managed cloudflared only (matches our port in its command line).
  pkill -f "cloudflared tunnel --no-autoupdate --url http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
  sleep 0.5
}

# --- Node.js -------------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  info "Node.js not found - trying to install via apt..."
  if command -v apt-get >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1; then
    sudo apt-get update -qq && sudo apt-get install -y -qq nodejs npm || true
  fi
  command -v node >/dev/null 2>&1 || die "Node.js is required. Install Node 20+ from https://nodejs.org and re-run."
fi
ok "Node.js $(node --version)"
NODE_MAJOR="$(node --version | sed 's/^v//' | cut -d. -f1)"
NODE_MINOR="$(node --version | sed 's/^v//' | cut -d. -f2)"
if [ "$NODE_MAJOR" -lt 20 ] || { [ "$NODE_MAJOR" = "20" ] && [ "$NODE_MINOR" -lt 19 ]; }; then
  warn "Node ^20.19 / 22.12+ is recommended (build tooling needs it). If the build fails, upgrade Node LTS from https://nodejs.org"
fi

mkdir -p "$INSTALL_DIR"

# --- Fetch/update sources (managed installs only) ------------------------------
if [ "$MANAGED" = "1" ]; then
  stop_old
  ZIP_URL="https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}"
  info "Downloading latest GuruBox from $ZIP_URL ..."
  TMPDIR_INSTALL="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$TMPDIR_INSTALL/src.zip" "$ZIP_URL" || die "Download failed for $ZIP_URL (if this repo is private, make it public or unzip a logged-in download and run scripts/install-linux.sh from there)"
  if command -v unzip >/dev/null 2>&1; then
    unzip -q -o "$TMPDIR_INSTALL/src.zip" -d "$TMPDIR_INSTALL/extract"
  else
    python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$TMPDIR_INSTALL/src.zip" "$TMPDIR_INSTALL/extract"
  fi
  SRC_DIR="$(find "$TMPDIR_INSTALL/extract" -maxdepth 1 -mindepth 1 -type d | head -n1)"
  [ -n "$SRC_DIR" ] || die "Downloaded archive had no source folder. Aborting."
  # Preserve our .env across the copy.
  if [ -f "$ENV_PATH" ]; then cp "$ENV_PATH" "$TMPDIR_INSTALL/env.bak"; fi
  cp -a "$SRC_DIR"/. "$INSTALL_DIR"/
  if [ -f "$TMPDIR_INSTALL/env.bak" ]; then cp "$TMPDIR_INSTALL/env.bak" "$ENV_PATH"; fi
  rm -rf "$TMPDIR_INSTALL"
  ok "GuruBox sources ready at $INSTALL_DIR"
else
  stop_old
  info "Using local GuruBox checkout at $INSTALL_DIR"
fi

# --- .env: create on first install, preserve afterwards ------------------------
if [ -f "$ENV_PATH" ]; then
  ok "Keeping existing .env at $ENV_PATH"
  grep -Eq '^PROXY_SECRET=\S+' "$ENV_PATH" || { echo "PROXY_SECRET=$(gen_secret)" >> "$ENV_PATH"; info "Added a generated PROXY_SECRET to .env"; }
else
  {
    echo "PORT=$PORT"
    echo "NODE_ENV=production"
    echo "PROXY_SECRET=$(gen_secret)"
  } > "$ENV_PATH"
  ok "Created .env with a new PROXY_SECRET at $ENV_PATH"
fi

# --- Dependencies + production build -------------------------------------------
install_rolldown_binding() {
  # Work around npm's optional-dependencies bug (npm/cli#4828): the
  # platform-native Rolldown binding that Vite 8 needs is sometimes
  # skipped during install. Install it explicitly (best effort).
  [ -f node_modules/rolldown/package.json ] || return 0
  local arch=""
  case "$(uname -m)" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 0 ;;
  esac
  local ver=""
  ver="$(node -p "try{require('./node_modules/rolldown/package.json').version}catch(e){''}" 2>/dev/null || true)"
  local pkg="@rolldown/binding-linux-${arch}-gnu"
  [ -n "$ver" ] && pkg="${pkg}@${ver}"
  info "Ensuring native binding $pkg ..."
  npm install --no-save --legacy-peer-deps "$pkg" || true
}

cd "$INSTALL_DIR"
info "Installing dependencies (first run can take a minute)..."
npm install --legacy-peer-deps --no-audit --no-fund || die "npm install failed. See errors above."
install_rolldown_binding
info "Building web UI..."
if ! npm run build; then
  # Rolldown (Vite 8) native binding missing = classic npm optional-deps bug,
  # often from an interrupted first install. Clean-reinstall once.
  warn "Build failed - likely a broken/interrupted npm install (missing native binding). Cleaning node_modules + lockfile and retrying once..."
  rm -rf node_modules package-lock.json
  if npm install --legacy-peer-deps --no-audit --no-fund; then
    install_rolldown_binding
    npm run build || warn "UI build still failing - continuing anyway (addon API + streams still work; only the pretty web page is missing)."
  else
    warn "Reinstall failed - continuing anyway (addon API + streams still work; only the pretty web page is missing)."
  fi
fi

# --- Start the addon -------------------------------------------------------------
info "Starting GuruBox addon in the background..."
nohup npx tsx server.ts >"$LOG_PATH" 2>"$ERR_LOG_PATH" &
ADDON_PID=$!
echo "$ADDON_PID" > "$INSTALL_DIR/addon.pid"

healthy=""
for _ in $(seq 1 60); do
  sleep 0.5
  kill -0 "$ADDON_PID" 2>/dev/null || break
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then healthy=1; break; fi
done
if [ -z "$healthy" ]; then
  warn "Addon did not become healthy on port $PORT. Last log lines:"
  tail -n 20 "$ERR_LOG_PATH" 2>/dev/null || true
  exit 1
fi
ok "Addon healthy on port $PORT (PID $ADDON_PID)"

# --- Optional built-in Cloudflare Quick Tunnel -----------------------------------
TUNNEL_URL=""
if [ "$ENABLE_TUNNEL" = "1" ]; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|amd64) CF_ARCH="amd64" ;;
    aarch64|arm64) CF_ARCH="arm64" ;;
    *) CF_ARCH="" ;;
  esac
  cf_size_ok() { [ -f "$CLOUDFLARED_PATH" ] && [ "$(stat -c%s "$CLOUDFLARED_PATH" 2>/dev/null || echo 0)" -ge 5000000 ]; }
  if [ -n "$CF_ARCH" ] && { ! cf_size_ok || [ "${UPDATE_TUNNEL:-}" = "1" ]; }; then
    info "Downloading Cloudflare Tunnel (cloudflared) for universal HTTPS access..."
    downloaded=""
    for cf_url in \
      "https://downloads.cloudflare.com/cloudflared/cloudflared-linux-${CF_ARCH}" \
      "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${CF_ARCH}"; do
      rm -f "$CLOUDFLARED_PATH"
      if curl -fsSL --retry 2 --speed-limit 20480 --speed-time 20 -o "$CLOUDFLARED_PATH" "$cf_url" && cf_size_ok; then
        downloaded=1; break
      fi
      warn "Download from that source was too slow/failed - trying next source..."
    done
    if [ -n "$downloaded" ]; then
      chmod +x "$CLOUDFLARED_PATH"
    else
      rm -f "$CLOUDFLARED_PATH"
      warn "Could not download cloudflared. Continuing with local/LAN URLs only (same-Wi-Fi Nuvio access still works in-app)."
    fi
  fi

  if [ -x "$CLOUDFLARED_PATH" ]; then
    info "Starting Cloudflare HTTPS Tunnel (takes ~5 seconds)..."
    nohup "$CLOUDFLARED_PATH" tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}" \
      >"$TUNNEL_LOG_PATH" 2>"$TUNNEL_ERR_PATH" &
    TUNNEL_PID=$!
    echo "$TUNNEL_PID" > "$INSTALL_DIR/tunnel.pid"
    for _ in $(seq 1 40); do
      sleep 0.5
      kill -0 "$TUNNEL_PID" 2>/dev/null || break
      TUNNEL_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_ERR_PATH" "$TUNNEL_LOG_PATH" 2>/dev/null | head -n1 | cut -d: -f2- || true)"
      [ -n "$TUNNEL_URL" ] && break
    done
  fi
fi

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo ""
echo "============================================================"
echo " Running! (listening on 0.0.0.0:$PORT)"
if [ -n "$TUNNEL_URL" ]; then
  echo ""
  echo " [BEST] Universal HTTPS URL (Nuvio & Stremio on PC, Phone, TV):"
  echo "   $TUNNEL_URL/manifest.json"
  echo "   Paste this into Nuvio: Settings -> Addons -> Add. Streams resolve"
  echo "   from THIS machine's IP and play INSIDE Nuvio."
  echo "   (Tunnel PID $TUNNEL_PID - note: the free Quick Tunnel URL resets on reboot)"
  echo ""
elif [ "$ENABLE_TUNNEL" = "1" ]; then
  warn "Tunnel URL not ready yet. Check: $TUNNEL_ERR_PATH"
fi
echo " This PC URL (Nuvio/Stremio)   : http://127.0.0.1:$PORT/manifest.json"
[ -n "$LAN_IP" ] && echo " Home Wi-Fi LAN (Nuvio/HTTP)   : http://$LAN_IP:$PORT/manifest.json"
echo " Health check                  : http://127.0.0.1:$PORT/health"
echo " Logs                          : $LOG_PATH"
echo " Install folder                : $INSTALL_DIR"
echo " Stop all                      : kill \$(cat $INSTALL_DIR/addon.pid $INSTALL_DIR/tunnel.pid 2>/dev/null) 2>/dev/null; fuser -k $PORT/tcp 2>/dev/null; pkill -f 'cloudflared tunnel --no-autoupdate' 2>/dev/null; true"
echo " Privacy                       : Keep your tunnel URL private - anyone with it uses your instance."
echo " Re-run this script anytime to update or get a fresh HTTPS URL."
echo "============================================================"
