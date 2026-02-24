import { Router } from "express";
import { asyncHandler } from "../utils/errors";

export const webhooksRouter = Router();

webhooksRouter.post(
  "/ack",
  asyncHandler(async (req, res) => {
    console.log("[POST /webhooks/ack] hit — body:", JSON.stringify(req.body));
    res.status(200).json({
      ok: true,
      received: req.body ?? null
    });
  })
);
