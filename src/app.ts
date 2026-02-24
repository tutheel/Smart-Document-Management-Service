import express, { type NextFunction, type Request, type Response } from "express";
import { healthRouter } from "./routes/health";
import { submissionsRouter } from "./routes/submissions";
import { webhooksRouter } from "./routes/webhooks";
import { errorHandler } from "./utils/errors";

export function createApp() {
  const app = express();

  app.use(express.json({ limit: "1mb" }));

  // ── Request logger ──────────────────────────────────────────────────────────
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    res.on("finish", () => {
      console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms)`);
    });
    next();
  });

  // ── Routes ──────────────────────────────────────────────────────────────────
  app.use("/health", healthRouter);
  app.use("/submissions", submissionsRouter);
  app.use("/webhooks", webhooksRouter);

  // ── 404 catch-all (no route matched) ────────────────────────────────────────
  app.use((req: Request, res: Response) => {
    console.warn(`[404] No route matched: ${req.method} ${req.originalUrl}`);
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: `Cannot ${req.method} ${req.originalUrl}`,
        hint: "Available routes: GET /health  POST /submissions  GET /submissions/:id  POST /webhooks/ack"
      }
    });
  });

  app.use(errorHandler);

  return app;
}
