/**
 * Persistent user directory.
 *
 * Passwords are stored only as scrypt hashes. The store is JSON-backed for a
 * single-node deployment and can be swapped for the durable Postgres store in
 * enterprise/­store without changing callers. A bootstrap administrator is
 * created from the environment on first run so a fresh deployment is usable.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "./passwords.js";
import { ROLES } from "./rbac.js";

export class UserStore {
  constructor({ file, bootstrap, logger }) {
    this.file = file;
    this.bootstrap = bootstrap ?? {};
    this.logger = logger;
    this.users = [];
    this.queue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw);
      this.users = Array.isArray(parsed?.users) ? parsed.users : [];
    } catch (error) {
      if (error.code !== "ENOENT") {
        this.logger?.warn("User store unreadable; starting fresh", { error: error.message });
      }
      this.users = [];
    }
    if (this.users.length === 0 && this.bootstrap?.username && this.bootstrap?.password) {
      await this.create({
        username: this.bootstrap.username,
        password: this.bootstrap.password,
        role: this.bootstrap.role ?? "admin",
      });
      this.logger?.info("Bootstrap administrator created", {
        username: this.bootstrap.username,
      });
    }
    return this;
  }

  #serialize(work) {
    this.queue = this.queue.then(work, work);
    return this.queue;
  }

  async #persist() {
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ version: 1, users: this.users }, null, 2), "utf8");
    await fs.rename(temp, this.file);
  }

  list() {
    return this.users.map(({ passwordHash, ...safe }) => safe);
  }

  get(id) {
    return this.users.find((user) => user.id === id) ?? null;
  }

  byUsername(username) {
    return this.users.find((user) => user.username === username) ?? null;
  }

  create({ username, password, role = "operator" }) {
    return this.#serialize(async () => {
      if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
        return { ok: false, error: { code: "invalid-username", message: "Invalid username." } };
      }
      if (!ROLES.includes(role)) {
        return { ok: false, error: { code: "invalid-role", message: "Invalid role." } };
      }
      if (this.byUsername(username)) {
        return { ok: false, error: { code: "conflict", message: "Username already exists." } };
      }
      const passwordHash = await hashPassword(password);
      const user = {
        id: `u-${randomUUID().slice(0, 8)}`,
        username,
        role,
        passwordHash,
        createdAt: Date.now(),
      };
      this.users.push(user);
      await this.#persist();
      const { passwordHash: _omit, ...safe } = user;
      return { ok: true, user: safe };
    });
  }

  updateRole(id, role) {
    return this.#serialize(async () => {
      if (!ROLES.includes(role)) {
        return { ok: false, error: { code: "invalid-role", message: "Invalid role." } };
      }
      const user = this.get(id);
      if (!user) return { ok: false, error: { code: "not-found", message: "User not found." } };
      user.role = role;
      await this.#persist();
      const { passwordHash: _omit, ...safe } = user;
      return { ok: true, user: safe };
    });
  }

  remove(id) {
    return this.#serialize(async () => {
      const before = this.users.length;
      this.users = this.users.filter((user) => user.id !== id);
      if (this.users.length === before) {
        return { ok: false, error: { code: "not-found", message: "User not found." } };
      }
      await this.#persist();
      return { ok: true };
    });
  }

  async authenticate(username, password) {
    const user = this.byUsername(username);
    if (!user) return { ok: false };
    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) return { ok: false };
    const { passwordHash: _omit, ...safe } = user;
    return { ok: true, user: safe };
  }
}