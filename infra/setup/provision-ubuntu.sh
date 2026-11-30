#!/usr/bin/env bash
# Provision Ubuntu 22.04/24.04 (native or WSL2) with the minimal toolchain for
# Kestrel: Node, ROS 2, PX4 SITL dependencies, Gazebo and the uXRCE-DDS agent.
# Run once; it is safe to re-run.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PX4_DIR="${PX4_DIR:-$ROOT/PX4-Autopilot-main/PX4-Autopilot-main}"
WITH_NUTTX="${WITH_NUTTX:-0}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == "Linux" ]] || die "Run this inside Ubuntu (WSL2 or native Linux), not on Windows/macOS."
command -v sudo >/dev/null || die "sudo is required."

# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "Ubuntu is required (detected ${ID:-unknown})."
case "${UBUNTU_CODENAME:-}" in
  noble) ROS_DISTRO_DEFAULT="jazzy" ;;
  jammy) ROS_DISTRO_DEFAULT="humble" ;;
  *) die "Use Ubuntu 22.04 (jammy) or 24.04 (noble); detected ${UBUNTU_CODENAME:-unknown}." ;;
esac
ROS_DISTRO="${ROS_DISTRO:-$ROS_DISTRO_DEFAULT}"

log "Ubuntu ${VERSION_ID} (${UBUNTU_CODENAME}) · ROS 2 ${ROS_DISTRO}"

log "Installing base packages"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl git build-essential cmake ninja-build pkg-config \
  python3 python3-pip python3-venv python3-dev python3-websockets \
  software-properties-common lsb-release gnupg

log "Installing Node.js 22 (NodeSource)"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node --version

log "Installing ROS 2 ${ROS_DISTRO} (ros-base + build tools)"
if ! command -v ros2 >/dev/null; then
  sudo add-apt-repository -y universe
  sudo curl -fsSL https://raw.githubusercontent.com/ros/rosdistro/master/ros.key \
    -o /usr/share/keyrings/ros-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/ros-archive-keyring.gpg] http://packages.ros.org/ros2/ubuntu ${UBUNTU_CODENAME} main" \
    | sudo tee /etc/apt/sources.list.d/ros2.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y "ros-${ROS_DISTRO}-ros-base" ros-dev-tools \
    python3-colcon-common-extensions python3-rosdep
fi
if ! rosdep --version >/dev/null 2>&1; then
  sudo rosdep init 2>/dev/null || true
  rosdep update || warn "rosdep update failed; build-ros2.sh will still try colcon."
fi

log "Installing the micro-ROS agent (snap, prebuilt)"
if ! command -v MicroXRCEAgent >/dev/null; then
  if command -v snap >/dev/null; then
    sudo snap install micro-ros-agent || warn "Snap install failed. Install MicroXRCEAgent manually (see docs/SETUP-SITL.md)."
  else
    warn "snap is not available. Install MicroXRCEAgent from the micro-ROS releases, then re-run the stack."
  fi
fi

if [[ -d "$PX4_DIR" ]]; then
  log "Installing PX4 SITL + Gazebo dependencies"
  if [[ "$WITH_NUTTX" == "1" ]]; then
    bash "$PX4_DIR/Tools/setup/ubuntu.sh"
  else
    bash "$PX4_DIR/Tools/setup/ubuntu.sh" --no-nuttx
  fi
else
  warn "PX4 source not found at $PX4_DIR. Set PX4_DIR or clone PX4 recursively (see docs/SETUP-SITL.md)."
fi

log "Provisioning complete"
cat <<EOF

Next steps (open a new shell so ROS 2 is on the path):

  source /opt/ros/${ROS_DISTRO}/setup.bash
  bash infra/setup/build-px4.sh          # SITL binary (add --clone if the source has no git metadata)
  bash infra/setup/build-ros2.sh         # px4_msgs + drone_gateway
  bash infra/run/start-stack.sh          # Gazebo + PX4 + agent + gateway + hub
  open http://localhost:8080

EOF
