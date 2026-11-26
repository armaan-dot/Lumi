#!/usr/bin/env bash
# Lumi setup for a clean Ubuntu 24.04 laptop. Safe to re-run.
#   scripts/install.sh            install deps, app, and the brain service
#   scripts/install.sh --kiosk    also start the browser full-screen at login
#   scripts/install.sh --check    only report whether this machine is ready
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"
MODE="${1:-install}"
NODE_MAJOR=22
say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
ok() { printf '  [ok]   %s\n' "$*"; }
bad() { printf '  [FAIL] %s\n' "$*"; FAILED=1; }

browser_bin() { for b in google-chrome chromium chromium-browser; do command -v "$b" >/dev/null && { command -v "$b"; return; }; done; }

check() {
  FAILED=0
  say "Readiness check"
  if command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=12)?0:1)'; then ok "node $(node -v)"; else bad "node >= 20.12 missing"; fi
  [ -d "$APP_DIR/node_modules/ws" ] && ok "npm dependencies installed" || bad "run: npm ci --omit=dev"
  B="$(browser_bin || true)"; [ -n "$B" ] && ok "browser $B" || bad "no Chrome/Chromium"
  case "$B" in /snap/*) bad "browser is the Chromium snap: speech recognition is usually missing there (Google Chrome .deb recommended)";; esac
  ls /dev/video* >/dev/null 2>&1 && ok "camera $(ls /dev/video* | head -1)" || bad "no /dev/video* camera"
  pactl info >/dev/null 2>&1 && ok "audio server: $(pactl info | sed -n 's/^Server Name: //p')" || bad "pactl cannot reach PipeWire/PulseAudio"
  command -v spd-say >/dev/null && ok "speech-dispatcher (offline TTS voices)" || bad "speech-dispatcher missing: TTS will be silent in Chrome on Linux"
  if [ -f "$APP_DIR/.env" ]; then
    perm=$(stat -c %a "$APP_DIR/.env"); [ "$perm" = 600 ] && ok ".env is private (600)" || bad ".env permissions are $perm, expected 600"
    grep -q '^ANTHROPIC_API_KEY=sk-' "$APP_DIR/.env" && ok "API key present (cloud mode)" || ok "no API key: will run in MOCK mode"
  else ok "no .env: will run in MOCK mode"; fi
  systemctl --user is-active --quiet lumi.service && ok "lumi.service running" || printf '  [--]   lumi.service not running\n'
  curl -fsS "http://127.0.0.1:8765/healthz" >/dev/null 2>&1 && ok "brain answers /healthz" || printf '  [--]   brain not reachable on :8765\n'
  return "$FAILED"
}

if [ "$MODE" = "--check" ]; then check; exit $?; fi
[ "$(id -u)" -eq 0 ] && { echo "Run as your normal user (sudo is used only for apt)."; exit 1; }

say "System packages"
sudo apt-get update -qq
# speech-dispatcher + espeak-ng: the offline voice Chrome uses on Linux.
# pipewire-pulse: Ubuntu 24.04's audio server answering the Pulse API Chrome talks to.
sudo apt-get install -y -qq curl ca-certificates gnupg procps alsa-utils v4l-utils \
  pipewire-pulse pulseaudio-utils espeak-ng speech-dispatcher speech-dispatcher-espeak-ng

say "Node.js ${NODE_MAJOR} (Ubuntu 24.04 ships 18, too old)"
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=12)?0:1)'; then
  sudo install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | sudo gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list >/dev/null
  sudo apt-get update -qq && sudo apt-get install -y -qq nodejs
fi

say "Browser"
# Ubuntu's chromium-browser package installs a confined snap whose Web Speech API is
# usually missing and whose camera/mic portals are unreliable, so prefer Chrome's .deb.
if ! command -v google-chrome >/dev/null; then
  if [ "$(dpkg --print-architecture)" = amd64 ]; then
    curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | sudo gpg --dearmor --yes -o /etc/apt/keyrings/google-chrome.gpg
    echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" | sudo tee /etc/apt/sources.list.d/google-chrome.list >/dev/null
    sudo apt-get update -qq && sudo apt-get install -y -qq google-chrome-stable
  else
    echo "  Chrome has no .deb for $(dpkg --print-architecture); falling back to Chromium (type instead of speaking if STT is missing)."
    sudo apt-get install -y -qq chromium-browser
  fi
fi

say "App dependencies (from the committed lockfile)"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)

say "Secrets"
if [ ! -f "$APP_DIR/.env" ]; then
  install -m 600 /dev/null "$APP_DIR/.env"
  printf '# ANTHROPIC_API_KEY=sk-ant-...   (leave unset for offline MOCK mode)\n# LAMP_MAX_CALLS=200\n# LAMP_MAX_TOKENS=600000\n' > "$APP_DIR/.env"
  echo "  created $APP_DIR/.env (mode 600) - add your API key there"
fi
chmod 600 "$APP_DIR/.env"

say "systemd user services"
mkdir -p "$UNIT_DIR"
NODE_BIN="$(command -v node)"
sed -e "s|@APP_DIR@|$APP_DIR|g" -e "s|@NODE@|$NODE_BIN|g" "$APP_DIR/scripts/lumi.service" > "$UNIT_DIR/lumi.service"
B="$(browser_bin)"
sed -e "s|@BROWSER@|$B|g" "$APP_DIR/scripts/lumi-kiosk.service" > "$UNIT_DIR/lumi-kiosk.service"
systemctl --user daemon-reload
systemctl --user enable --now lumi.service
loginctl enable-linger "$USER" >/dev/null 2>&1 || true   # brain keeps running without an open session
if [ "$MODE" = "--kiosk" ]; then systemctl --user enable lumi-kiosk.service; echo "  kiosk browser starts at next graphical login"; fi

check || true
echo
echo "Open:  $B --app=http://127.0.0.1:8765     logs:  journalctl --user -u lumi -f"
