#!/usr/bin/env bash
# Start the full Kestrel SITL stack:
#   Gazebo + PX4 SITL -> MicroXRCEAgent -> drone_gateway -> hub/dashboard
#
# Stop everything with Ctrl+C. Logs land in .data/logs/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PX4_DIR="${PX4_DIR:-$ROOT/PX4-Autopilot-main/PX4-Autopilot-main}"
# Prefer the clone produced by `build-px4.sh --clone` when the bundled snapshot
# has no buildable source.
if [[ ! -d "$PX4_DIR/.git" && ! -x "$PX4_DIR/build/px4_sitl_default/bin/px4" && -d "$ROOT/.px4/.git" ]]; then
  PX4_DIR="$ROOT/.px4"
fi
PX4_SIM_MODEL="${PX4_SIM_MODEL:-gz_x500}"
HEADLESS="${HEADLESS:-1}"          # WSL: keep 1 unless WSLg is working
AGENT_PORT="${AGENT_PORT:-8888}"
ROS_DISTRO="${ROS_DISTRO:-}"
LOG_DIR="$ROOT/.data/logs"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

if [[ -z "$ROS_DISTRO" ]]; then
  for candidate in jazzy humble iron; do
    if [[ -f "/opt/ros/$candidate/setup.bash" ]]; then ROS_DISTRO="$candidate"; break; fi
  done
fi
[[ -n "$ROS_DISTRO" && -f "/opt/ros/$ROS_DISTRO/setup.bash" ]] \
  || die "ROS 2 not found. Run infra/setup/provision-ubuntu.sh, then open a new shell."
[[ -f "$ROOT/ros2_ws/install/setup.bash" ]] \
  || die "Gateway is not built. Run: bash infra/setup/build-ros2.sh"
# The micro-ROS agent is named MicroXRCEAgent (native) or micro-ros-agent (snap).
export PATH="$PATH:/snap/bin"
AGENT_BIN="$(command -v MicroXRCEAgent || command -v micro-ros-agent || true)"
[[ -n "$AGENT_BIN" ]] \
  || die "micro-ROS agent not found. Install micro-ros-agent (snap) or see docs/SETUP-SITL.md. Ensure /snap/bin is on PATH."

if [[ ! -x "$PX4_DIR/build/px4_sitl_default/bin/px4" && ! -d "$PX4_DIR/.git" ]]; then
  cat >&2 <<EOF
PX4 is not buildable at $PX4_DIR.

The bundled folder is a source snapshot with empty submodules. Build a
recursive clone once (about 2 GB), then re-run this script:

  bash infra/setup/build-px4.sh --clone
  PX4_DIR=$ROOT/.px4 bash infra/run/start-stack.sh

See docs/SETUP-SITL.md for details.
EOF
  exit 1
fi

if [[ ! -d "$ROOT/node_modules" ]]; then
  log "Installing dashboard dependencies"
  (cd "$ROOT" && npm install)
fi

mkdir -p "$LOG_DIR"
# ROS 2 setup scripts reference unset variables; disable nounset while sourcing.
set +u
# shellcheck disable=SC1090
source "/opt/ros/$ROS_DISTRO/setup.bash"
# shellcheck disable=SC1091
source "$ROOT/ros2_ws/install/setup.bash"
set -u

PX4_PID=""
AGENT_PID=""
GATEWAY_PID=""

cleanup() {
  trap - EXIT INT TERM
  log "Stopping Kestrel stack"
  for pid in "$GATEWAY_PID" "$AGENT_PID" "$PX4_PID"; do
    [[ -n "$pid" ]] && kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

log "Starting micro-ROS agent ($AGENT_BIN) on udp4:$AGENT_PORT"
"$AGENT_BIN" udp4 -p "$AGENT_PORT" >"$LOG_DIR/agent.log" 2>&1 &
AGENT_PID=$!

log "Starting PX4 SITL ($PX4_SIM_MODEL, headless=$HEADLESS)"
(
  cd "$PX4_DIR"
  HEADLESS="$HEADLESS" make px4_sitl "$PX4_SIM_MODEL"
) >"$LOG_DIR/px4.log" 2>&1 &
PX4_PID=$!

log "Starting Kestrel gateway (WS 8765)"
ros2 launch drone_gateway gateway.launch.py start_agent:=false \
  >"$LOG_DIR/gateway.log" 2>&1 &
GATEWAY_PID=$!

log "Building the dashboard"
(cd "$ROOT" && npm run build)

cat <<EOF

Kestrel stack is starting.

  Dashboard   http://localhost:8080
  Gateway     ws://127.0.0.1:8765
  PX4 log     $LOG_DIR/px4.log
  Agent log   $LOG_DIR/agent.log
  Gateway log $LOG_DIR/gateway.log

First PX4 build can take several minutes. The gateway discovers topics as soon
as PX4 is ready, so no restart is needed. Press Ctrl+C to stop everything.

EOF

node --env-file-if-exists="$ROOT/.env" "$ROOT/server/src/index.js"
