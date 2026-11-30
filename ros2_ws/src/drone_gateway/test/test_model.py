"""Unit tests for the gateway's pure logic (no ROS installation required)."""

import math
import unittest
from types import SimpleNamespace

from drone_gateway.model import (
    MissionFollower,
    TelemetryAssembler,
    custom_mode,
    latlon_offset,
    quaternion_to_euler,
    wrap180,
)


def quaternion_from_yaw(yaw_rad: float):
    return (math.cos(yaw_rad / 2.0), 0.0, 0.0, math.sin(yaw_rad / 2.0))


class QuaternionTest(unittest.TestCase):
    def test_identity_is_level(self):
        roll, pitch, yaw = quaternion_to_euler(1.0, 0.0, 0.0, 0.0)
        self.assertAlmostEqual(roll, 0.0, places=6)
        self.assertAlmostEqual(pitch, 0.0, places=6)
        self.assertAlmostEqual(yaw, 0.0, places=6)

    def test_yaw_quarter_turn(self):
        roll, pitch, yaw = quaternion_to_euler(*quaternion_from_yaw(math.pi / 2))
        self.assertAlmostEqual(roll, 0.0, places=6)
        self.assertAlmostEqual(pitch, 0.0, places=6)
        self.assertAlmostEqual(yaw, math.pi / 2, places=6)

    def test_roll_quarter_turn(self):
        w = math.cos(math.pi / 4)
        x = math.sin(math.pi / 4)
        roll, _, _ = quaternion_to_euler(w, x, 0.0, 0.0)
        self.assertAlmostEqual(roll, math.pi / 2, places=6)

    def test_wrap180(self):
        self.assertAlmostEqual(wrap180(3 * math.pi), math.pi, places=6)
        self.assertAlmostEqual(wrap180(-3 * math.pi), math.pi, places=6)


class ProjectionTest(unittest.TestCase):
    def test_offset_north_and_east(self):
        north, east = latlon_offset(47.0, 8.0, 47.001, 8.0)
        self.assertAlmostEqual(north, 111.2, delta=0.5)
        self.assertAlmostEqual(east, 0.0, delta=0.5)

        north, east = latlon_offset(47.0, 8.0, 47.0, 8.001)
        self.assertAlmostEqual(north, 0.0, delta=0.5)
        self.assertAlmostEqual(east, 75.8, delta=0.6)


class CustomModeTest(unittest.TestCase):
    def test_offboard(self):
        self.assertEqual(custom_mode(6, 0), 6 << 16)

    def test_auto_loiter(self):
        self.assertEqual(custom_mode(4, 3), (4 << 16) | 3)


class TelemetryTest(unittest.TestCase):
    def _assembler(self):
        assembler = TelemetryAssembler()
        assembler.update(
            "local",
            SimpleNamespace(x=1.0, y=2.0, z=-30.0, vx=3.0, vy=4.0, vz=-1.0, xy_valid=True, z_valid=True),
        )
        assembler.update(
            "global_position",
            SimpleNamespace(lat=47.397742, lon=8.545594, alt=518.0, lat_lon_valid=True, alt_valid=True),
        )
        assembler.update(
            "attitude", SimpleNamespace(q=list(quaternion_from_yaw(math.pi / 2)), timestamp=1)
        )
        assembler.update(
            "status", SimpleNamespace(arming_state=2, nav_state=14, failsafe=False)
        )
        assembler.update(
            "battery",
            SimpleNamespace(voltage_v=24.4, current_a=7.2, remaining=0.62, temperature=31.0),
        )
        assembler.update(
            "gnss",
            SimpleNamespace(
                receiver=SimpleNamespace(fix_type=3, eph=0.8, satellites_used=14)
            ),
        )
        assembler.update("land_detected", SimpleNamespace(landed=False))
        return assembler

    def test_frame_matches_protocol(self):
        frame = self._assembler().frame(1_700_000_000_000)
        self.assertEqual(frame["source"], "ros2")
        self.assertFalse(frame["sim"])
        self.assertTrue(frame["armed"])
        self.assertEqual(frame["mode"], "OFFBOARD")
        self.assertAlmostEqual(frame["altRel"], 30.0)
        self.assertAlmostEqual(frame["altMsl"], 518.0)
        self.assertAlmostEqual(frame["groundSpeed"], 5.0)
        self.assertAlmostEqual(frame["heading"], 90.0, places=3)
        self.assertAlmostEqual(frame["climbRate"], 1.0)
        self.assertEqual(frame["battery"]["remaining"], 0.62)
        self.assertEqual(frame["gps"]["fix"], 3)
        self.assertEqual(frame["gps"]["satellites"], 14)
        self.assertTrue(frame["ekf"]["ok"])
        self.assertEqual(frame["lat"], 47.397742)

    def test_invalid_battery_and_gnss_use_null(self):
        assembler = self._assembler()
        assembler.update(
            "battery",
            SimpleNamespace(voltage_v=0.0, current_a=-1.0, remaining=-1.0, temperature=float("nan")),
        )
        assembler.update(
            "gnss", SimpleNamespace(receiver=SimpleNamespace(fix_type=0, eph=float("nan")))
        )
        frame = assembler.frame(1_700_000_000_000)
        self.assertIsNone(frame["battery"]["voltage"])
        self.assertIsNone(frame["battery"]["current"])
        self.assertIsNone(frame["battery"]["remaining"])
        self.assertIsNone(frame["battery"]["temperature"])
        self.assertEqual(frame["gps"]["fix"], 0)
        self.assertIsNone(frame["gps"]["satellites"])
        self.assertIsNone(frame["gps"]["eph"])

    def test_heading_keeps_last_valid_position(self):
        assembler = self._assembler()
        assembler.frame(1)
        assembler.update(
            "global_position",
            SimpleNamespace(lat=0.0, lon=0.0, alt=0.0, lat_lon_valid=False),
        )
        last = assembler.frame(2)
        self.assertAlmostEqual(last["lat"], 47.397742)
        self.assertAlmostEqual(last["lon"], 8.545594)


class MissionFollowerTest(unittest.TestCase):
    def _mission(self):
        return {
            "id": "m1",
            "waypoints": [
                {"seq": 1, "lat": 47.3986, "lon": 8.545594, "altRel": 20, "speed": 5, "hold": 0, "action": "WAYPOINT"},
                {"seq": 2, "lat": 47.3986, "lon": 8.5465, "altRel": 25, "speed": 5, "hold": 0, "action": "WAYPOINT"},
            ],
        }

    def test_requires_waypoints(self):
        follower = MissionFollower()
        self.assertFalse(follower.set_mission({"waypoints": []}))
        self.assertFalse(follower.set_mission({"waypoints": [{"lat": "x"}]}))
        self.assertFalse(follower.start())

    def test_sequences_waypoints(self):
        follower = MissionFollower()
        self.assertTrue(follower.set_mission(self._mission()))
        self.assertTrue(follower.start())

        local = SimpleNamespace(x=0.0, y=0.0, z=-20.0)
        global_position = SimpleNamespace(lat=47.397742, lon=8.545594)
        target = follower.target(0.0, local, global_position, 0.0)
        self.assertIsNotNone(target)
        self.assertAlmostEqual(target["n"], 95.4, delta=1.0)
        self.assertAlmostEqual(target["d"], -20.0)
        self.assertEqual(target["seq"], 0)

        # Arrive at waypoint 1: local and global agree, on target and at altitude.
        local = SimpleNamespace(x=95.5, y=0.0, z=-20.0)
        global_position = SimpleNamespace(lat=47.3986, lon=8.545594)
        target = follower.target(10.0, local, global_position, 0.0)
        self.assertEqual(target["seq"], 1)
        self.assertGreater(target["e"], 0.0)

        # Waypoint 2 reached: mission completes and stops streaming.
        local = SimpleNamespace(x=95.5, y=68.7, z=-25.0)
        global_position = SimpleNamespace(lat=47.3986, lon=8.5465)
        target = follower.target(20.0, local, global_position, 0.0)
        self.assertIsNone(target)
        self.assertFalse(follower.active)
        self.assertEqual(follower.state, "done")

    def test_hold_stops_until_timeout(self):
        mission = self._mission()
        mission["waypoints"][0]["hold"] = 5.0
        follower = MissionFollower()
        follower.set_mission(mission)
        follower.start()

        local = SimpleNamespace(x=0.0, y=0.0, z=-20.0)
        global_position = SimpleNamespace(lat=47.397742, lon=8.545594)

        self.assertEqual(follower.target(0.0, local, global_position, 0.0)["seq"], 0)
        local = SimpleNamespace(x=95.5, y=0.0, z=-20.0)
        arrived_global = SimpleNamespace(lat=47.3986, lon=8.545594)
        held = follower.target(1.0, local, arrived_global, 0.0)
        self.assertEqual(held["seq"], 0)
        self.assertEqual(follower.state, "hold")

        advanced = follower.target(7.0, local, arrived_global, 0.0)
        self.assertEqual(advanced["seq"], 1)

    def test_land_item_flags_landing(self):
        mission = self._mission()
        mission["waypoints"][0]["action"] = "LAND"
        mission["waypoints"][0]["altRel"] = 0
        mission["waypoints"][0]["lat"] = 47.397742
        mission["waypoints"][0]["lon"] = 8.545594
        follower = MissionFollower()
        follower.set_mission(mission)
        follower.start()
        target = follower.target(
            0.0,
            SimpleNamespace(x=0.0, y=0.0, z=-0.1),
            SimpleNamespace(lat=47.397742, lon=8.545594),
            0.0,
        )
        self.assertTrue(target.get("land"))
        self.assertFalse(follower.active)
        self.assertEqual(follower.state, "land")


if __name__ == "__main__":
    unittest.main()
