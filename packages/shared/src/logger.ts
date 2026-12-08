import pino from "pino";

/** Structured logger. Never log secrets, auth headers, or full Reddit content. */
export function createLogger(service: string) {
  return pino({
    level: process.env.LOG_LEVEL ?? "info",
    base: { service },
    redact: {
      paths: ["*.authorization", "*.Authorization", "*.password", "*.apiKey", "*['x-rapidapi-key']", "*['X-RapidAPI-Key']", "headers"],
      censor: "[redacted]",
    },
  });
}
export type Logger = ReturnType<typeof createLogger>;
