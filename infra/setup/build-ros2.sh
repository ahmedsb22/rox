#!/usr/bin/env bash
# Build px4_msgs and the Kestrel ROS 2 gateway into ros2_ws/install.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WS="$ROOT/ros2_ws"
PX4_MSGS_BRANCH="${PX4_MSGS_BRANCH:-main}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

ROS_DISTRO="${ROS_DISTRO:-}"
if [[ -z "$ROS_DISTRO" ]]; then
  for candidate in jazzy humble iron; do
    if [[ -f "/opt/ros/$candidate/setup.bash" ]]; then ROS_DISTRO="$candidate"; break; fi
  done
fi
[[ -n "$ROS_DISTRO" && -f "/opt/ros/$ROS_DISTRO/setup.bash" ]] \
  || die "ROS 2 is not installed. Run infra/setup/provision-ubuntu.sh first."

# ROS 2 setup scripts reference unset variables; disable nounset while sourcing.
set +u
# shellcheck disable=SC1090
source "/opt/ros/$ROS_DISTRO/setup.bash"
set -u

if [[ ! -d "$WS/src/px4_msgs/.git" ]]; then
  log "Cloning px4_msgs ($PX4_MSGS_BRANCH) - it must match your PX4 version"
  rm -rf "$WS/src/px4_msgs"
  git clone --depth 1 --branch "$PX4_MSGS_BRANCH" \
    https://github.com/PX4/px4_msgs.git "$WS/src/px4_msgs"
fi

if command -v rosdep >/dev/null 2>&1; then
  log "Installing package dependencies with rosdep"
  rosdep install --from-paths "$WS/src" --ignore-src -y \
    --rosdistro "$ROS_DISTRO" || echo "rosdep reported missing keys; continuing with colcon."
fi

log "Building drone_msgs + drone_gateway"
cd "$WS"
# console_direct+ avoids a colcon-parallel-executor crash on the fancy status
# line ("can't multiply sequence by non-int of type 'NoneType'"); COLUMNS gives
# the status handler a valid width on non-tty/WSL terminals.
export COLUMNS="${COLUMNS:-120}"
colcon build --symlink-install --packages-up-to drone_gateway \
  --cmake-args -DCMAKE_BUILD_TYPE=Release \
  --event-handlers console_direct+

log "Gateway built. Source it with:"
echo "  source $WS/install/setup.bash"
