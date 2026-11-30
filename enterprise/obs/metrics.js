/**
 * Lightweight metrics registry with a Prometheus text exposition endpoint.
 *
 * Counters and gauges are process-local (no dependency). When OpenTelemetry is
 * installed and OTEL_EXPORTER_OTLP_ENDPOINT is set, the same numbers can be
 * mirrored to a collector; the core stays dependency-free by default.
 */

export class Metrics {
  constructor() {
    this.counters = new Map();
    this.gauges = new Map();
    this.startedAt = Date.now();
  }

  inc(name, value = 1, labels = {}) {
    const key = this.#key(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);
  }

  set(name, value, labels = {}) {
    this.gauges.set(this.#key(name, labels), value);
  }

  #key(name, labels) {
    const parts = Object.entries(labels).map(([k, v]) => `${k}="${v}"`);
    return parts.length ? `${name}{${parts.join(",")}}` : name;
  }

  render() {
    const lines = [];
    for (const [key, value] of this.counters) lines.push(`# TYPE ${key.split("{")[0]} counter`, `${key} ${value}`);
    for (const [key, value] of this.gauges) lines.push(`# TYPE ${key.split("{")[0]} gauge`, `${key} ${value}`);
    lines.push(`# TYPE kestrel_uptime_seconds gauge`, `kestrel_uptime_seconds ${Math.round((Date.now() - this.startedAt) / 1000)}`);
    return lines.join("\n") + "\n";
  }
}