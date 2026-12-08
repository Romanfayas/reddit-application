import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { pinoHttp } from "pino-http";
import { db } from "@rci/database";
import { getRedditProvider } from "@rci/reddit-provider";
import { aiConfigProblem, aiEnabled, createLogger, env } from "@rci/shared";
import { errorHandler, notFound } from "./lib/errors.js";
import { requireAuth } from "./middleware/auth.js";
import { authRouter } from "./modules/auth.routes.js";
import { workspaceRouter } from "./modules/workspace.routes.js";
import { companyRouter } from "./modules/company.routes.js";
import { feedbackRouter } from "./modules/feedback.routes.js";
import { analyticsRouter } from "./modules/analytics.routes.js";
import { featuresRouter } from "./modules/features.routes.js";
import { adsRouter } from "./modules/ads.routes.js";
import { monidRouter } from "./modules/monid.routes.js";

export function createApp() {
  const log = createLogger("api");
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: env().WEB_URL }));
  app.use(express.json({ limit: "100kb" }));
  app.use(pinoHttp({ logger: log, autoLogging: { ignore: (req) => req.url === "/health" } }));

  app.get("/health", async (_req, res) => {
    await db().query("SELECT 1");
    res.json({ ok: true });
  });

  const api = express.Router();
  api.use("/auth", rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false }), authRouter);
  api.use(rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: "draft-7", legacyHeaders: false }));
  api.use("/workspaces", workspaceRouter);
  api.get("/provider", requireAuth, (_req, res) => {
    const p = getRedditProvider();
    res.json({ name: p.name, capabilities: p.capabilities, ai: { provider: env().AI_PROVIDER, enabled: aiEnabled(), problem: aiConfigProblem() } });
  });
  api.use(companyRouter);
  api.use(feedbackRouter);
  api.use(analyticsRouter);
  api.use(featuresRouter);
  api.use(adsRouter);
  api.use(monidRouter);
  api.use(() => { throw notFound("Route"); });

  app.use("/api/v1", api);
  app.use(errorHandler(log));
  return app;
}
