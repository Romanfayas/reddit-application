import { AppError } from "./errors.js";

export interface Cursor { v: string | number; id: number }

export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof c?.id !== "number" || (typeof c.v !== "string" && typeof c.v !== "number")) throw new Error();
    return c;
  } catch {
    throw new AppError(400, "invalid_cursor", "Invalid pagination cursor");
  }
}
