import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db, tx } from "@rci/database";
import { AppError, parse } from "../lib/errors.js";
import { requireAuth, signToken } from "../middleware/auth.js";
import { createWorkspace } from "./workspace.routes.js";

const registerSchema = z.object({
  name: z.string().trim().min(1).max(150),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8).max(200),
  workspaceName: z.string().trim().min(1).max(255).optional(),
});
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1) });

async function workspacesFor(userId: number) {
  const { rows } = await db().query(
    `SELECT w.id, w.name, w.slug, w.status, wm.role FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id WHERE wm.user_id = $1 ORDER BY w.id`,
    [userId],
  );
  return rows;
}

export const authRouter = Router();

authRouter.post("/register", async (req, res) => {
  const body = parse(registerSchema, req.body);
  const passwordHash = await bcrypt.hash(body.password, 12);
  const user = await tx(async (client) => {
    const exists = await client.query("SELECT 1 FROM users WHERE email = $1", [body.email]);
    if (exists.rowCount) throw new AppError(409, "email_taken", "An account with this email already exists");
    const { rows: [u] } = await client.query(
      "INSERT INTO users (name, email, password_hash) VALUES ($1,$2,$3) RETURNING id, name, email",
      [body.name, body.email, passwordHash],
    );
    await createWorkspace(client, u.id, body.workspaceName ?? `${body.name}'s workspace`);
    return u;
  });
  res.status(201).json({ token: signToken(user.id), user, workspaces: await workspacesFor(user.id) });
});

authRouter.post("/login", async (req, res) => {
  const body = parse(loginSchema, req.body);
  const { rows: [u] } = await db().query("SELECT id, name, email, password_hash, is_active FROM users WHERE email = $1", [body.email]);
  // Same error for unknown email and wrong password.
  if (!u || !u.is_active || !(await bcrypt.compare(body.password, u.password_hash))) {
    throw new AppError(401, "invalid_credentials", "Invalid email or password");
  }
  res.json({ token: signToken(u.id), user: { id: u.id, name: u.name, email: u.email }, workspaces: await workspacesFor(u.id) });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows: [u] } = await db().query("SELECT id, name, email FROM users WHERE id = $1 AND is_active", [req.user!.id]);
  if (!u) throw new AppError(401, "unauthenticated", "User not found");
  res.json({ user: u, workspaces: await workspacesFor(u.id) });
});

authRouter.post("/logout", requireAuth, (_req, res) => {
  // Stateless access tokens: the client discards the token. (Refresh-token rotation is a follow-up.)
  res.status(204).end();
});
