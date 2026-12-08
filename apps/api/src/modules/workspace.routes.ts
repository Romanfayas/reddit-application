import { Router } from "express";
import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { db, tx } from "@rci/database";
import { parse } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { workspaceAccess } from "../middleware/tenant.js";

export async function createWorkspace(client: PoolClient, userId: number, name: string) {
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "workspace"}-${crypto.randomBytes(3).toString("hex")}`;
  const { rows: [w] } = await client.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1,$2,$3) RETURNING id, name, slug, status",
    [name, slug, userId],
  );
  await client.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ($1,$2,'owner',now())",
    [w.id, userId],
  );
  return { ...w, role: "owner" };
}

export const workspaceRouter = Router();
workspaceRouter.use(requireAuth);

workspaceRouter.get("/", async (req, res) => {
  const { rows } = await db().query(
    `SELECT w.id, w.name, w.slug, w.status, wm.role FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id WHERE wm.user_id = $1 ORDER BY w.id`,
    [req.user!.id],
  );
  res.json({ data: rows });
});

workspaceRouter.post("/", async (req, res) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1).max(255) }), req.body);
  const w = await tx((client) => createWorkspace(client, req.user!.id, name));
  res.status(201).json(w);
});

workspaceRouter.get("/:workspaceId", workspaceAccess(), async (req, res) => {
  const { rows: [w] } = await db().query("SELECT id, name, slug, status, created_at FROM workspaces WHERE id = $1", [req.tenant!.workspaceId]);
  res.json({ ...w, role: req.tenant!.role });
});
