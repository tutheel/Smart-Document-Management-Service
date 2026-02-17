import express from "express";
import { healthRouter } from "./routes/health";
import { submissionsRouter } from "./routes/submissions";
import { webhooksRouter } from "./routes/webhooks";
import { errorHandler } from "./utils/errors";

export function createApp() {
  const app = express();

  app.use(express.json({ limit: "1mb" }));

  app.use("/health", healthRouter);
  app.use("/submissions", submissionsRouter);
  app.use("/webhooks", webhooksRouter);

  app.use(errorHandler);

  return app;
}
