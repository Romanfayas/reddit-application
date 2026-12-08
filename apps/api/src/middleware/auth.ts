import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { env, type Role } from "@rci/shared";
import { AppError } from "../lib/errors.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: { id: number };
      tenant?: { workspaceId: number; role: Role; companyId?: number };
    }
  }
}

export function signToken(userId: number): string {
  return jwt.sign({ sub: String(userId) }, env().JWT_ACCESS_SECRET, { expiresIn: env().JWT_ACCESS_TTL as jwt.SignOptions["expiresIn"] });
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw new AppError(401, "unauthenticated", "Missing bearer token");
  try {
    const payload = jwt.verify(header.slice(7), env().JWT_ACCESS_SECRET) as jwt.JwtPayload;
    req.user = { id: Number(payload.sub) };
  } catch {
    throw new AppError(401, "unauthenticated", "Invalid or expired token");
  }
  next();
};
