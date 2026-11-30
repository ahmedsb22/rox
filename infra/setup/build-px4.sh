#!/usr/bin/env bash
# Build the PX4 SITL binary used by Kestrel.
#
# Two supported layouts:
#   1. A normal git clone with submodules initialised (recommended).
#   2. The bundled source snapshot, which has empty submodule folders. Pass
#      --clone to fetch a buildable PX4 checkout into .px4/ once.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PX4_DIR="${PX4_DIR:-$ROOT/PX4-Autopilot-main/PX4-Autopilot-main}"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

if [[ "${1:-}" == "--clone" ]]; then
  PX4_DIR="$ROOT/.px4"
  if [[ -d "$PX4_DIR/.git" ]]; then
    log "Reusing existing PX4 checkout at $PX4_DIR"
  else
    log "Cloning PX4 with submodules into $PX4_DIR (about 2 GB, first run only)"
    git clone --recursive --depth 1 https://github.com/PX4/PX4-Autopilot.git "$PX4_DIR"
  fi
fi

[[ -d "$PX4_DIR" ]] || die "PX4 not found at $PX4_DIR. Set PX4_DIR or pass --clone."

if [[ ! -d "$PX4_DIR/.git" ]]; then
  cat >&2 <<EOF
This PX4 copy is a source snapshot without git metadata or submodule content:

  $PX4_DIR

Submodules (NuttX, Micro-XRCE-DDS-Client, mavlink, libevents, Gazebo models)
are not present, so PX4 cannot build. Do one of:

  bash infra/setup/build-px4.sh --clone     # clones into .px4/ and builds
  # or, for a clone you already have:
  PX4_DIR=/path/to/PX4-Autopilot bash infra/setup/build-px4.sh

EOF
  exit 1
fi

log "Initialising pinned submodules (NuttX, uXRCE-DDS, mavlink, Gazebo assets)"
# A previous interrupted clone can leave stale git index.lock files that block
# submodule checkout. Remove them, then retry once.
find "$PX4_DIR/.git/modules" -name index.lock -delete 2>/dev/null || true
if ! git -C "$PX4_DIR" submodule update --init --recursive --depth 1; then
  warn "Submodule update hit a stale lock; cleaning and retrying once."
  find "$PX4_DIR/.git/modules" -name index.lock -delete 2>/dev/null || true
  git -C "$PX4_DIR" submodule update --init --recursive --depth 1
fi

for path in \
  src/modules/mavlink/mavlink \
  src/modules/uxrce_dds_client/Micro-XRCE-DDS-Client \
  src/lib/events/libevents \
  Tools/simulation/gz
do
  if [[ ! -e "$PX4_DIR/$path" ]]; then
    die "Submodule missing after init: $path. Re-run: git -C \"$PX4_DIR\" submodule update --init --recursive"
  fi
done

log "Building px4_sitl_default with $JOBS jobs"
make -C "$PX4_DIR" px4_sitl_default -j"$JOBS"

[[ -x "$PX4_DIR/build/px4_sitl_default/bin/px4" ]] \
  || die "Build finished but the SITL binary is missing. Check the build output above."

log "PX4 SITL ready: $PX4_DIR/build/px4_sitl_default/bin/px4"
