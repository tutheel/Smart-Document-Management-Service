import { createApp } from "./app";
import { config } from "./config";
import { runMigrations } from "./db/migrate";
import { pool } from "./db/pool";

async function startServer(): Promise<void> {
  await runMigrations();

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`API listening on http://localhost:${config.port}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

if (require.main === module) {
  startServer().catch(async (error: unknown) => {
    console.error("Failed to start server", error);
    await pool.end();
    process.exit(1);
  });
}
