import { createApp } from "./app";
import { config } from "./config";
import { runMigrations } from "./db/migrate";
import { pool } from "./db/pool";

async function startServer(): Promise<void> {
  console.log("[startup] Running DB migrations...");
  await runMigrations();
  console.log("[startup] Migrations complete.");

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[startup] API listening on http://localhost:${config.port}`);
    console.log("[startup] Registered routes:");
    console.log("  GET  /health");
    console.log("  POST /submissions");
    console.log("  GET  /submissions/:id");
    console.log("  POST /webhooks/ack");
  });

  const shutdown = async (signal: string) => {
    console.log(`[startup] ${signal} received, shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

if (require.main === module) {
  startServer().catch(async (error: unknown) => {
    console.error("Failed to start server", error);
    await pool.end();
    process.exit(1);
  });
}
