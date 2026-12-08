/**
 * Tenant authorization (design doc §5.2). The active workspace is always derived
 * from a verified membership — never trusted from the request. Resources in
 * another workspace return 404 so their existence is not revealed.
 */
import type { RequestHandler } from "express";
import { db } from "@rci/database";
import type { Role } from "@rci/shared";
import { AppError, forbidden, notFound } from "../lib/errors.js";

const RANK: Record<Role, number> = { viewer: 0, analyst: 1, admin: 2, owner: 3 };

function idParam(raw: unknown, name: string): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new AppError(400, "invalid_id", `Invalid ${name}`);
  return n;
}

function authorize(role: Role, min: Role) {
  if (RANK[role] < RANK[min]) throw forbidden();
}

export function workspaceAccess(min: Role = "viewer"): RequestHandler {
  return async (req, _res, next) => {
    const workspaceId = idParam(req.params.workspaceId, "workspaceId");
    const { rows } = await db().query(
      "SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [workspaceId, req.user!.id]);
    if (!rows[0]) throw notFound("Workspace");
    authorize(rows[0].role, min);
    req.tenant = { workspaceId, role: rows[0].role };
    next();
  };
}

/** Resolve a child resource to its workspace, then check membership. */
function resourceAccess(table: string, param: string, label: string, min: Role): RequestHandler {
  return async (req, _res, next) => {
    const id = idParam(req.params[param], param);
    const companyCol = table === "monitored_companies" ? "r.id" : "r.company_id";
    const { rows } = await db().query(
      `SELECT r.workspace_id, ${companyCol} AS company_id, wm.role
       FROM ${table} r JOIN workspace_members wm ON wm.workspace_id = r.workspace_id AND wm.user_id = $2
       WHERE r.id = $1`,
      [id, req.user!.id],
    );
    if (!rows[0]) throw notFound(label);
    authorize(rows[0].role, min);
    req.tenant = { workspaceId: rows[0].workspace_id, role: rows[0].role, companyId: rows[0].company_id };
    next();
  };
}

export const companyAccess = (min: Role = "viewer") => resourceAccess("monitored_companies", "companyId", "Company", min);
export const keywordAccess = (min: Role = "analyst") => resourceAccess("search_keywords", "keywordId", "Keyword", min);
export const subredditAccess = (min: Role = "analyst") => resourceAccess("monitored_subreddits", "subredditId", "Subreddit", min);
export const featureAccess = (min: Role = "viewer") => resourceAccess("company_features", "featureId", "Feature", min);
