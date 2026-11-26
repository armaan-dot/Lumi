#!/usr/bin/env bash
# CPU and memory of the brain and the whole browser process tree while the demo runs.
#   scripts/measure.sh [seconds=120]          (Linux; run alongside the live demo)
# CPU% is measured from /proc tick deltas over each 1 s window (100% = one core), not the
# lifetime average that `ps %cpu` reports. Memory is PSS (shared pages split fairly between
# processes), so summing Chrome's many processes does not double-count.
set -euo pipefail
D=${1:-120}
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p data
HZ=$(getconf CLK_TCK); NCPU=$(nproc)

brain_pid() { systemctl --user show -p MainPID --value lumi.service 2>/dev/null | grep -v '^0$' || pgrep -f 'node .*server/index\.js' | head -1; }
browser_pids() { # every descendant of the browser that has the Lumi page open
  local root; root=$(pgrep -f -- '--app=http://127.0.0.1:8765' | head -1 || true)
  [ -z "$root" ] && root=$(pgrep -o -f 'chrome|chromium' || true)
  [ -z "$root" ] && return 0
  ps -eo pid=,ppid= | awk -v r="$root" '{p[$1]=$2} END {for (i in p) {x=i; while (x && x!=r) x=p[x]; if (x==r) print i}}'
}
ticks() { local t=0 p; for p in "$@"; do [ -r "/proc/$p/stat" ] && t=$((t + $(awk '{print $14+$15}' "/proc/$p/stat" 2>/dev/null || echo 0))); done; echo "$t"; }
pss_mb() { local k=0 p; for p in "$@"; do [ -r "/proc/$p/smaps_rollup" ] && k=$((k + $(awk '/^Pss:/{print $2}' "/proc/$p/smaps_rollup"))); done; echo $((k / 1024)); }

B=$(brain_pid || true); [ -z "$B" ] && { echo "brain not running"; exit 1; }
OUT=data/measure.csv
echo "t,brain_cpu_pct,brain_pss_mb,browser_cpu_pct,browser_pss_mb,load1" | tee "$OUT"
read -r -a W <<<"$(browser_pids | tr '\n' ' ')"
b0=$(ticks "$B"); w0=$(ticks "${W[@]}")
for ((i = 1; i <= D; i++)); do
  sleep 1
  read -r -a W <<<"$(browser_pids | tr '\n' ' ')"
  b1=$(ticks "$B"); w1=$(ticks "${W[@]}")
  bc=$(( (b1 - b0) * 100 / HZ )); wc=$(( (w1 - w0) * 100 / HZ )); ((wc < 0)) && wc=0
  echo "$i,$bc,$(pss_mb "$B"),$wc,$(pss_mb "${W[@]}"),$(cut -d' ' -f1 /proc/loadavg)" | tee -a "$OUT"
  b0=$b1; w0=$w1
done
awk -F, -v n="$NCPU" 'NR>1 {bc+=$2; wc+=$4; if($2>bm)bm=$2; if($4>wm)wm=$4; if($3>br)br=$3; if($5>wr)wr=$5; k++}
  END {printf "\nsummary over %ds on %d cores (100%% = one core):\n  brain   cpu mean %.1f%% max %d%%  pss peak %d MB\n  browser cpu mean %.1f%% max %d%%  pss peak %d MB\n", k, n, bc/k, bm, br, wc/k, wm, wr}' "$OUT"
echo; echo "--- brain /metrics ---"; curl -s localhost:8765/metrics | head -40 || true
