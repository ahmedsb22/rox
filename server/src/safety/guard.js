/**
 * Safety automation.
 *
 * Wraps the pure rules with per-flight state: alerts are raised/cleared once,
 * corrective actions are rate limited and de-duplicated, and the memory resets
 * when the vehicle disarms so the next flight gets the same protection.
 */

import { evaluateSafety } from "../../../shared/safety.js";

export class SafetyGuard {
  constructor({
    limits,
    onAction = null,
    onEvent = null,
    logger = null,
    cooldownMs = 20000,
  }) {
    this.limits = limits;
    this.onAction = onAction;
    this.onEvent = onEvent;
    this.logger = logger;
    this.cooldownMs = cooldownMs;
    this.lastAlerts = [];
    this.actionKeys = new Set();
    this.lastActionAt = 0;
  }

  /**
   * @param {{telemetry: object|null, mission: object|null, link: object, now?: number}} input
   * @returns {{level: string, alerts: Array<object>, actions: Array<object>}}
   */
  evaluate({ telemetry, mission, link, now = Date.now() }) {
    const result = evaluateSafety({
      telemetry,
      mission,
      limits: this.limits,
      link,
      now,
    });

    const previous = new Map(this.lastAlerts.map((item) => [item.code, item]));
    const current = new Map(result.alerts.map((item) => [item.code, item]));

    for (const item of result.alerts) {
      if (!previous.has(item.code) && item.severity !== "info") {
        this.onEvent?.({ type: "raised", alert: item });
      }
    }
    for (const item of this.lastAlerts) {
      if (!current.has(item.code) && item.severity !== "info") {
        this.onEvent?.({ type: "cleared", alert: item });
      }
    }

    if (telemetry && telemetry.armed === false) {
      // Fresh automation budget for the next flight.
      this.actionKeys.clear();
    }

    for (const action of result.actions) {
      if (this.actionKeys.has(action.code)) continue;
      if (now - this.lastActionAt < this.cooldownMs) continue;
      this.actionKeys.add(action.code);
      this.lastActionAt = now;
      this.logger?.warn("Safety action dispatched", {
        action: action.action,
        reason: action.reason,
      });
      this.onAction?.(action);
    }

    this.lastAlerts = result.alerts;
    return result;
  }
}
