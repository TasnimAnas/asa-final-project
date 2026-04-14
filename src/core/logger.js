// JSON logger used by both agents. Structured logs are easier to reuse
// later in the final report and validation tables.
const LEVELS = new Map([
  ["debug", 10],
  ["info", 20],
  ["warn", 30],
  ["error", 40],
]);

export const createLogger = ({ agent = "SYSTEM", level = "info" } = {}) => {
  const threshold = LEVELS.get(level) ?? LEVELS.get("info");

  const write = (logLevel, event, data = {}) => {
    if ((LEVELS.get(logLevel) ?? 20) < threshold) return;
    const record = {
      time: Date.now(),
      level: logLevel,
      agent,
      event: typeof event === "string" ? event : "message",
      ...(typeof event === "string" ? data : { data: event }),
    };
    const line = JSON.stringify(record);
    if (logLevel === "error") console.error(line);
    else if (logLevel === "warn") console.warn(line);
    else console.log(line);
  };

  return {
    debug: (event, data) => write("debug", event, data),
    info: (event, data) => write("info", event, data),
    warn: (event, data) => write("warn", event, data),
    error: (event, data) => {
      if (event instanceof Error) {
        write("error", "error", { message: event.message, stack: event.stack });
      } else {
        write("error", event, data);
      }
    },
    child: (childAgent) => createLogger({ agent: childAgent, level }),
  };
};
