/**
 * Minimal structured logger. One dependency-free module keeps startup fast and
 * leaves room for a JSON sink when Kestrel is deployed with a log collector.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

function serialize(meta) {
  if (meta === undefined) return "";
  try {
    return ` ${JSON.stringify(meta)}`;
  } catch {
    return " [unserializable]";
  }
}

export function createLogger(level = "info") {
  const threshold = LEVELS[level] ?? LEVELS.info;

  const make = (scope) => {
    const write = (lvl, message, meta) => {
      if (LEVELS[lvl] < threshold) return;
      const line = `${new Date().toISOString()} ${lvl.toUpperCase().padEnd(5)} ${
        scope ? `[${scope}] ` : ""
      }${message}${serialize(meta)}`;
      if (lvl === "error") console.error(line);
      else if (lvl === "warn") console.warn(line);
      else console.log(line);
    };
    return {
      level,
      debug: (message, meta) => write("debug", message, meta),
      info: (message, meta) => write("info", message, meta),
      warn: (message, meta) => write("warn", message, meta),
      error: (message, meta) => write("error", message, meta),
      child: (name) => make(scope ? `${scope}:${name}` : name),
    };
  };

  return make("");
}
