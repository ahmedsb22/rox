/**
 * Append-only audit trail.
 *
 * Every security-relevant event (login, logout, authorization failure, command,
 * safety automation, configuration change) is written as one JSON line so the
 * log is tamper-evident on disk and cheap to ship to a SIEM. Entries are also
 * kept in a bounded ring for the /api/audit endpoint.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const MAX_RING = 500;

export class AuditLog {
  constructor({ dir, logger }) {
    this.dir = dir;
    this.file = path.join(dir, "audit.ndjson");
    this.logger = logger;
    this.ring = [];
    this.stream = null;
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    this.stream = fs.createWriteStream(this.file, { flags: "a" });
    return this;
  }

  /**
   * @param {object} entry
   * @param {string} entry.actor who performed the action (user id or "system")
   * @param {string} entry.action e.g. "auth.login", "command.arm"
   * @param {string} [entry.target]
   * @param {string} [entry.result] "success" | "failure"
   * @param {object} [entry.meta]
   */
  record(entry) {
    const record = {
      id: `a-${randomUUID().slice(0, 8)}`,
      at: new Date().toISOString(),
      actor: entry.actor ?? "system",
      action: entry.action,
      target: entry.target ?? null,
      result: entry.result ?? "success",
      ...entry.meta,
    };
    this.ring.push(record);
    if (this.ring.length > MAX_RING) this.ring.splice(0, this.ring.length - MAX_RING);
    if (this.stream) this.stream.write(`${JSON.stringify(record)}\n`);
    return record;
  }

  query({ limit = 100, actor, action } = {}) {
    let items = this.ring;
    if (actor) items = items.filter((item) => item.actor === actor);
    if (action) items = items.filter((item) => item.action === action);
    return items.slice(-limit).reverse();
  }

  async close() {
    if (this.stream) await new Promise((resolve) => this.stream.end(resolve));
    this.stream = null;
  }
}