/**
 * Plugin registry for sensors, payloads and environment providers.
 *
 * A plugin is a plain object: { name, type, init(ctx), read?(), dispose?() }.
 * The registry is the extension point that lets integrators add a camera, a
 * multispectral sensor, a UTM feed or a custom provider without touching the
 * core. Plugins are isolated: a throwing plugin is quarantined, never crashes
 * the hub.
 */

export class PluginRegistry {
  constructor({ logger } = {}) {
    this.logger = logger;
    this.plugins = new Map();
  }

  register(plugin) {
    if (!plugin?.name || typeof plugin.name !== "string") {
      throw new Error("Plugin requires a string name.");
    }
    if (this.plugins.has(plugin.name)) {
      throw new Error(`Plugin "${plugin.name}" already registered.`);
    }
    this.plugins.set(plugin.name, { ...plugin, healthy: true });
    this.logger?.info("Plugin registered", { name: plugin.name, type: plugin.type ?? "generic" });
    return plugin;
  }

  get(name) {
    return this.plugins.get(name) ?? null;
  }

  list() {
    return [...this.plugins.values()].map(({ name, type, healthy }) => ({ name, type, healthy }));
  }

  byType(type) {
    return [...this.plugins.values()].filter((plugin) => plugin.type === type);
  }

  async initAll(ctx) {
    for (const plugin of this.plugins.values()) {
      try {
        await plugin.init?.(ctx);
      } catch (error) {
        plugin.healthy = false;
        this.logger?.warn("Plugin init failed", { name: plugin.name, error: error.message });
      }
    }
  }

  async read(name) {
    const plugin = this.plugins.get(name);
    if (!plugin) return null;
    try {
      return await plugin.read?.();
    } catch (error) {
      plugin.healthy = false;
      this.logger?.warn("Plugin read failed", { name, error: error.message });
      return null;
    }
  }

  async disposeAll() {
    for (const plugin of this.plugins.values()) {
      try {
        await plugin.dispose?.();
      } catch {
        // best effort
      }
    }
  }
}