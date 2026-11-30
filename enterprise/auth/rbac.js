/**
 * Role-based access control.
 *
 * Roles are ordered (viewer < operator < admin). A route declares the minimum
 * role it needs; `authorize` returns whether a user's role satisfies it. The
 * permission matrix is the single place that maps capabilities to roles so the
 * HTTP layer, the WebSocket layer and the UI agree.
 */

export const ROLES = Object.freeze(["viewer", "operator", "admin"]);

const RANK = Object.freeze({ viewer: 0, operator: 1, admin: 2 });

/** Capability -> minimum role. */
export const PERMISSIONS = Object.freeze({
  "state.read": "viewer",
  "telemetry.read": "viewer",
  "mission.read": "viewer",
  "recording.read": "viewer",
  "audit.read": "operator",
  "environment.read": "viewer",
  "command.arm": "operator",
  "command.disarm": "operator",
  "command.fly": "operator",
  "command.mission": "operator",
  "command.emergency": "operator",
  "mission.write": "operator",
  "recording.write": "operator",
  "sim.fault": "operator",
  "fleet.read": "viewer",
  "fleet.write": "admin",
  "user.manage": "admin",
  "system.admin": "admin",
});

export function roleRank(role) {
  return RANK[role] ?? -1;
}

export function satisfies(role, required) {
  return roleRank(role) >= roleRank(required);
}

/** Map a protocol action to the capability it requires. */
export function capabilityForAction(action) {
  if (action === "arm" || action === "disarm") return "command.arm";
  if (action === "terminate") return "command.emergency";
  if (action.startsWith("mission.")) return "command.mission";
  return "command.fly";
}

export function authorize(role, capability) {
  const required = PERMISSIONS[capability];
  if (!required) return false;
  return satisfies(role, required);
}

export function canPerformAction(role, action) {
  return authorize(role, capabilityForAction(action));
}