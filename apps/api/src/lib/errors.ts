import type { ErrorRequestHandler } from "express";
import { ZodError, type ZodTypeAny, type z } from "zod";
import type { Logger } from "@rci/shared";

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = "Resource") => new AppError(404, "not_found", `${what} not found`);
export const forbidden = () => new AppError(403, "forbidden", "You do not have permission for this action");

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new AppError(400, "validation_error", "Invalid request", r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  return r.data;
}

/** Consistent error shape; never leaks stack traces or provider credentials (§10.7). */
export function errorHandler(log: Logger): ErrorRequestHandler {
  return (err, _req, res, _next) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: { code: "validation_error", message: "Invalid request" } });
      return;
    }
    if (err?.code === "23505") {
      res.status(409).json({ error: { code: "conflict", message: "Already exists" } });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: { code: "invalid_json", message: "Malformed JSON body" } });
      return;
    }
    log.error({ err: err instanceof Error ? { message: err.message, stack: err.stack } : err }, "unhandled error");
    res.status(500).json({ error: { code: "internal_error", message: "Something went wrong" } });
  };
}
