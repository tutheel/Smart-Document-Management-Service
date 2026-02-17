import { Pool } from "pg";
import { config } from "../config";

export const pool = new Pool({
  connectionString: config.databaseUrl
});

pool.on("error", (err: Error) => {
  console.error("Unexpected PostgreSQL pool error", err);
});
