import { Router } from "express";
import { pool } from "../db/pool";
import { asyncHandler } from "../utils/errors";

export const healthRouter = Router();

healthRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  })
);
