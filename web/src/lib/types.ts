/** Wire types mirrored from `shared/` and the server snapshots. */

export type Severity = "info" | "warning" | "critical";
export type SafetyLevel = "nominal" | "warning" | "critical";
export type LinkState = "connected" | "degraded" | "offline";
export type ConnectionState = "connecting" | "open" | "closed";

export interface HomePoint {
  lat: number;
  lon: number;
  altMsl: number;
}

export interface Battery {
  voltage: number | null;
  remaining: number | null;
  current: number | null;
  temperature: number | null;
}

export interface Gnss {
  fix: number | null;
  satellites: number | null;
  eph: number | null;
}

export interface MissionProgress {
  active: boolean;
  currentSeq: number;
  total: number;
  state: string;
}

export interface Telemetry {
  t: number;
  source: "sim" | "ros2" | "mavlink";
  sim?: boolean;
  armed: boolean;
  mode: string;
  navState: number;
  landed: boolean;
  failsafe: boolean;
  lat: number;
  lon: number;
  altMsl: number;
  altRel: number;
  altAgl?: number;
  vn: number;
  ve: number;
  vd: number;
  groundSpeed: number;
  airSpeed: number;
  roll: number;
  pitch: number;
  yaw: number;
  heading: number;
  climbRate: number;
  battery: Battery;
  gps: Gnss;
  ekf?: { ok: boolean; flags: number };
  home?: HomePoint | null;
  position?: { x: number; y: number; z: number };
  flightTimeS?: number;
  mission?: MissionProgress;
  wind?: { north: number; east: number };
}

export interface Waypoint {
  id: string;
  seq: number;
  lat: number;
  lon: number;
  altRel: number;
  speed: number;
  hold: number;
  action: string;
}

export interface MissionFence {
  enabled: boolean;
  maxRadius: number;
  maxAltRel: number;
  minAltRel: number;
}

export interface Mission {
  id: string;
  name: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  home: HomePoint | null;
  defaults: { altRel: number; speed: number };
  fence: MissionFence;
  waypoints: Waypoint[];
}

export interface VerdictIssue {
  path: string;
  code: string;
  message: string;
}

export interface Verdict {
  valid: boolean;
  errors: VerdictIssue[];
  warnings: VerdictIssue[];
  stats: {
    count: number;
    distanceM: number;
    durationS: number;
    maxAltRel: number;
    minAltRel: number;
    radiusM: number;
  };
}

export interface Alert {
  code: string;
  severity: Severity;
  title: string;
  detail: string;
}

export interface AppEvent {
  id: string;
  at: number;
  severity: Severity;
  code: string;
  title: string;
  detail: string;
}

export interface SafetyLimits {
  maxAltRel: number;
  maxGroundSpeed: number;
  geofenceRadiusM: number;
  lowBatteryPct: number;
  criticalBatteryPct: number;
  minSatellites: number;
  linkWarnMs: number;
  linkLostMs: number;
}

export interface LinkInfo {
  state: LinkState;
  source: string;
  lastAt: number;
  latencyMs: number | null;
  messages: number;
  url: string | null;
}

export interface RecorderInfo {
  recording: boolean;
  id: string | null;
  startedAt: number | null;
  samples: number;
}

export interface Snapshot {
  protocol: number;
  serverTime: number;
  startedAt: number;
  uptimeS: number;
  revision: number;
  version: string;
  source: "sim" | "ros2" | "mavlink";
  sim: boolean;
  telemetry: Telemetry | null;
  mission: Mission | null;
  link: LinkInfo;
  safety: { level: SafetyLevel; alerts: Alert[]; checkedAt: number };
  recorder: RecorderInfo;
  events: AppEvent[];
  limits: SafetyLimits;
  config?: { limits: SafetyLimits; home: HomePoint | null };
}

export interface Toast {
  id: string;
  kind: "success" | "error" | "info";
  title: string;
  detail?: string;
}

export type CommandAction =
  | "arm"
  | "disarm"
  | "takeoff"
  | "land"
  | "rtl"
  | "hold"
  | "goto"
  | "set_mode"
  | "mission.start"
  | "mission.pause"
  | "mission.resume"
  | "mission.stop"
  | "terminate"
  | "set_camera"
  | "set_gimbal"
  | "set_payload";

export type SimFault =
  | "gps_loss"
  | "link_loss"
  | "wind_gust"
  | "battery_drop"
  | "none";
