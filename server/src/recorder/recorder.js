/**
 * Flight recorder.
 *
 * Samples are appended as NDJSON so a crashed session loses at most one line,
 * and are capped to protect a laptop disk. Metadata is written separately so
 * the recordings list is a cheap directory scan.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const SAMPLE_FIELDS = [
  "t",
  "lat",
  "lon",
  "altRel",
  "altMsl",
  "groundSpeed",
  "climbRate",
  "roll",
  "pitch",
  "yaw",
  "mode",
  "armed",
];

function sampleFrom(frame) {
  const sample = {};
  for (const field of SAMPLE_FIELDS) sample[field] = frame[field];
  sample.batteryPct = frame.battery?.remaining;
  return sample;
}

function safeId(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, "");
}

export class Recorder {
  constructor({ dir, maxSamples = 200000, logger }) {
    this.dir = dir;
    this.maxSamples = maxSamples;
    this.logger = logger;
    this.session = null;
    this.stream = null;
    this.samples = 0;
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    return this;
  }

  get state() {
    return {
      recording: Boolean(this.session),
      id: this.session?.id ?? null,
      startedAt: this.session?.startedAt ?? null,
      samples: this.samples,
    };
  }

  async start({ mission = null, source = "sim" } = {}) {
    if (this.session) return { ok: true, session: this.session };
    const startedAt = Date.now();
    const id = `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    const meta = {
      id,
      startedAt,
      endedAt: null,
      source,
      missionId: mission?.id ?? null,
      missionName: mission?.name ?? null,
      samples: 0,
      durationS: 0,
      maxAltRel: 0,
      maxGroundSpeed: 0,
    };
    this.session = meta;
    this.samples = 0;
    this.stream = fs.createWriteStream(path.join(this.dir, `${id}.jsonl`), {
      flags: "a",
    });
    await this.#writeMeta(meta);
    this.logger.info("Recording started", { id });
    return { ok: true, session: meta };
  }

  /** Append one sample; no-op when not recording or when the cap is hit. */
  append(frame) {
    if (!this.session || !this.stream || !frame) return;
    if (this.samples >= this.maxSamples) {
      this.logger.warn("Recorder reached sample cap", { id: this.session.id });
      this.stop();
      return;
    }
    this.stream.write(`${JSON.stringify(sampleFrom(frame))}\n`);
    this.samples += 1;
    this.session.maxAltRel = Math.max(this.session.maxAltRel, frame.altRel ?? 0);
    this.session.maxGroundSpeed = Math.max(
      this.session.maxGroundSpeed,
      frame.groundSpeed ?? 0,
    );
  }

  async stop() {
    if (!this.session) return { ok: true, session: null };
    const meta = {
      ...this.session,
      endedAt: Date.now(),
      samples: this.samples,
      durationS: Math.round((Date.now() - this.session.startedAt) / 1000),
    };
    if (this.stream) {
      await new Promise((resolve) => this.stream.end(resolve));
    }
    this.stream = null;
    this.session = null;
    await this.#writeMeta(meta);
    this.logger.info("Recording stopped", { id: meta.id, samples: meta.samples });
    return { ok: true, session: meta };
  }

  async #writeMeta(meta) {
    await fsp.writeFile(
      path.join(this.dir, `${meta.id}.json`),
      JSON.stringify(meta, null, 2),
      "utf8",
    );
  }

  async list() {
    let entries = [];
    try {
      entries = await fsp.readdir(this.dir);
    } catch {
      return [];
    }
    const metas = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      try {
        const raw = await fsp.readFile(path.join(this.dir, entry), "utf8");
        metas.push(JSON.parse(raw));
      } catch {
        // Skip unreadable metadata rather than failing the whole list.
      }
    }
    return metas.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  }

  async read(id) {
    const clean = safeId(id);
    if (!clean) return null;
    const metaPath = path.join(this.dir, `${clean}.json`);
    const dataPath = path.join(this.dir, `${clean}.jsonl`);
    let meta;
    try {
      meta = JSON.parse(await fsp.readFile(metaPath, "utf8"));
    } catch {
      return null;
    }
    let samples = [];
    try {
      const raw = await fsp.readFile(dataPath, "utf8");
      samples = raw
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      samples = [];
    }
    return { meta, samples };
  }

  /** Absolute path of the raw NDJSON, for the download endpoint. */
  rawPath(id) {
    const clean = safeId(id);
    return clean ? path.join(this.dir, `${clean}.jsonl`) : null;
  }
}
