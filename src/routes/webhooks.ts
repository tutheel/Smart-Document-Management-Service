import { Router } from "express";
import { asyncHandler } from "../utils/errors";

export const webhooksRouter = Router();

webhooksRouter.post(
  "/ack",
  asyncHandler(async (req, res) => {
    res.status(200).json({
      ok: true,
      received: req.body ?? null
    });
  })
);
