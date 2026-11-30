/**
 * Authentication & authorization context.
 *
 * Returns a uniform object whether or not auth is enabled, so the HTTP and
 * WebSocket layers can call `authenticate()` and `authorize()` without branching.
 * When disabled, everything is permitted (single-operator lab mode).
 */

import { UserStore } from "./users.js";
import { issueToken, verifyToken } from "./tokens.js";
import { AuditLog } from "../audit/audit.js";
import { authorize, canPerformAction, capabilityForAction } from "./rbac.js";

function bearer(req) {
  const header = req.headers?.authorization ?? "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  return null;
}

export function createDisabledContext() {
  return {
    enabled: false,
    users: null,
    audit: { record() {}, query: () => [], close: async () => {} },
    authenticate: () => null,
    authenticateToken: () => null,
    authorize: () => true,
    canPerformAction: () => true,
    capabilityForAction,
    issue: () => null,
    ttlSeconds: 0,
  };
}

export async function createAuthContext(config, logger) {
  if (!config.auth.enabled) return createDisabledContext();

  const users = new UserStore({
    file: config.auth.usersFile,
    bootstrap: config.auth.bootstrap,
    logger,
  });
  await users.init();

  const audit = new AuditLog({ dir: config.audit.dir, logger });
  await audit.init();

  function verify(token) {
    return verifyToken(token, { secret: config.auth.secret });
  }

  function issue(user, extra = {}) {
    return issueToken(
      { sub: user.id, username: user.username, role: user.role, ...extra },
      { secret: config.auth.secret, ttlSeconds: config.auth.ttlSeconds },
    );
  }

  function authenticateToken(token) {
    const claims = verify(token);
    if (!claims) return null;
    const user = users.get(claims.sub);
    if (!user || user.role !== claims.role) return null;
    return { user, claims };
  }

  function authenticate(req) {
    const token = bearer(req);
    if (!token) return null;
    return authenticateToken(token);
  }

  logger.info("Authentication enabled", { ttlSeconds: config.auth.ttlSeconds });

  return {
    enabled: true,
    users,
    audit,
    authenticate,
    authenticateToken,
    authorize,
    canPerformAction,
    capabilityForAction,
    issue,
    ttlSeconds: config.auth.ttlSeconds,
  };
}