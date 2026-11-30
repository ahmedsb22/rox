"""PX4 topic discovery.

PX4 renames uORB topics between releases (for example vehicle_gps_position ->
vehicle_gnss). The gateway inspects the live graph instead of assuming one
layout, so a firmware upgrade degrades gracefully instead of crashing.
"""

from __future__ import annotations

import time
from typing import Dict, List

TOPIC_CANDIDATES: Dict[str, List[str]] = {
    "local": ["/fmu/out/vehicle_local_position"],
    "global_position": ["/fmu/out/vehicle_global_position"],
    "attitude": ["/fmu/out/vehicle_attitude"],
    "status": ["/fmu/out/vehicle_status", "/fmu/out/vehicle_status_v1"],
    "battery": ["/fmu/out/battery_status"],
    "home": ["/fmu/out/home_position"],
    "land_detected": ["/fmu/out/vehicle_land_detected"],
    "gnss": ["/fmu/out/vehicle_gnss", "/fmu/out/vehicle_gps_position"],
    "ekf_flags": ["/fmu/out/estimator_status_flags"],
    "command_ack": ["/fmu/out/vehicle_command_ack"],
}

REQUIRED = ("local", "global_position", "attitude", "status")


def discover(node, timeout_s: float = 10.0) -> Dict[str, List[str]]:
    """Return the ROS graph's topic/types map once PX4 topics appear."""
    deadline = time.time() + timeout_s
    topics: Dict[str, List[str]] = {}
    while time.time() < deadline:
        try:
            topics = dict(node.get_topic_names_and_types())
        except Exception:  # noqa: BLE001 - graph can be transiently unavailable
            topics = {}
        if any(name.startswith("/fmu/out/") for name in topics):
            return topics
        time.sleep(0.5)
    return topics


def resolve(topics: Dict[str, List[str]]) -> Dict[str, str]:
    """Map logical names to the first available concrete topic."""
    resolved: Dict[str, str] = {}
    for key, candidates in TOPIC_CANDIDATES.items():
        for name in candidates:
            if name in topics:
                resolved[key] = name
                break
    return resolved
