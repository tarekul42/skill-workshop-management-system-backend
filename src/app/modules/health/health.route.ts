import express, { Request, Response } from "express";
import mongoose from "mongoose";
import { redisClient } from "../../config/redis.config.js";
import { mailQueue } from "../../jobs/mail.queue.js";
import checkAuth from "../../middlewares/checkAuth.js";
import { healthLimiter } from "../../utils/rateLimiter.js";
import { withTimeout } from "../../utils/withTimeout.js";
import { UserRole } from "../user/user.interface.js";

const router = express.Router();

// Redis/BullMQ can hang indefinitely when the connection is unhealthy
// (e.g. TLS mismatch retry loop). Health checks must fail fast instead
// of blocking callers — the admin dashboard waits on this endpoint.
export const HEALTH_CHECK_TIMEOUT_MS = 1500;


router.use(healthLimiter);

/**
 * @openapi
 * tags:
 *   name: Health
 *   description: Health and status endpoints
 */

/**
 * @openapi
 * /health/:
 *   get:
 *     summary: Root endpoint
 *     description: Check if the backend is running.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Backend is up and running.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: "#/components/schemas/BaseResponse"
 *       429:
 *         $ref: "#/components/responses/TooManyRequestsError"
 *       500:
 *         $ref: "#/components/responses/InternalServerError"
 */
router.get("/", (_req: Request, res: Response) => {
  res.status(200).json({
    message: "Skill Workshop Management System Backend is up and running.",
  });
});

/**
 * @openapi
 * /health/ping:
 *   get:
 *     summary: Ping endpoint
 *     description: Simple health ping, returns pong.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Pong
 *         content:
 *           application/json:
 *             schema:
 *               $ref: "#/components/schemas/BaseResponse"
 *       429:
 *         $ref: "#/components/responses/TooManyRequestsError"
 *       500:
 *         $ref: "#/components/responses/InternalServerError"
 */
router.get("/ping", (_req, res) => {
  res.json({ message: "pong" });
});

/**
 * @openapi
 * /health/check-version:
 *   get:
 *     summary: Check version
 *     description: Returns API version and server status.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Version info
 *         content:
 *           application/json:
 *             schema:
 *               $ref: "#/components/schemas/BaseResponse"
 *       429:
 *         $ref: "#/components/responses/TooManyRequestsError"
 *       500:
 *         $ref: "#/components/responses/InternalServerError"
 */
router.get("/check-version", (_req: Request, res: Response) => {
  res.json({
    version: "1.0.0",
    timestamp: new Date().toISOString(),
    message: "Server is running.",
  });
});

/**
 * @openapi
 * /health/health-check:
 *   get:
 *     summary: Health check
 *     description: Returns server health status and uptime.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Server is healthy
 *         content:
 *           application/json:
 *             schema:
 *               $ref: "#/components/schemas/BaseResponse"
 *       429:
 *         $ref: "#/components/responses/TooManyRequestsError"
 *       500:
 *         $ref: "#/components/responses/InternalServerError"
 */
router.get("/health-check", (_req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

/**
 * @openapi
 * /health/dashboard:
 *   get:
 *     summary: Advanced health dashboard
 *     description: >
 *       Returns detailed health information including Redis memory usage,
 *       database connection latency, and mail queue length.
 *       Requires ADMIN or SUPER_ADMIN role.
 *     tags: [Health]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Detailed health status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   enum: [healthy, degraded]
 *                   example: healthy
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *                 uptime:
 *                   type: number
 *                   description: Server uptime in seconds
 *                 responseTimeMs:
 *                   type: integer
 *                   description: Time taken to compute health check (ms)
 *                 redis:
 *                   type: object
 *                   properties:
 *                     memoryBytes:
 *                       type: integer
 *                       nullable: true
 *                       description: Redis used memory in bytes
 *                     connected:
 *                       type: boolean
 *                 database:
 *                   type: object
 *                   properties:
 *                     connected:
 *                       type: boolean
 *                     latencyMs:
 *                       type: number
 *                       nullable: true
 *                       description: MongoDB ping latency in milliseconds
 *                 queue:
 *                   type: object
 *                   properties:
 *                     name:
 *                       type: string
 *                       example: mail
 *                     length:
 *                       type: integer
 *                       nullable: true
 *                       description: Total jobs across waiting, active, delayed, and failed states
 *       401:
 *         $ref: "#/components/responses/UnauthorizedError"
 *       403:
 *         $ref: "#/components/responses/ForbiddenError"
 *       429:
 *         $ref: "#/components/responses/TooManyRequestsError"
 *       500:
 *         $ref: "#/components/responses/InternalServerError"
 */
router.get(
  "/dashboard",
  checkAuth(UserRole.ADMIN, UserRole.SUPER_ADMIN),
  async (_req: Request, res: Response) => {
    const startedAt = Date.now();

    let redisMemoryBytes: number | null = null;
    let dbLatencyMs: number | null = null;
    let queueLength: number | null;

    // Redis memory usage
    try {
      if (redisClient.isOpen) {
        const info = await withTimeout(redisClient.info("memory"), HEALTH_CHECK_TIMEOUT_MS);
        const match = info.match(/used_memory:(\d+)/);
        if (match) {
          redisMemoryBytes = Number(match[1]);
        }
      }
    } catch {
      redisMemoryBytes = null;
    }

    // DB connection latency
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
        const start = process.hrtime();
        await withTimeout(mongoose.connection.db.admin().ping(), HEALTH_CHECK_TIMEOUT_MS);
        const diff = process.hrtime(start);
        dbLatencyMs = diff[0] * 1000 + diff[1] / 1e6;
      }
    } catch {
      dbLatencyMs = null;
    }

    // Queue length
    try {
      const [waiting, active, delayed, failed] = await withTimeout(
        Promise.all([
          mailQueue.getWaitingCount(),
          mailQueue.getActiveCount(),
          mailQueue.getDelayedCount(),
          mailQueue.getFailedCount(),
        ]),
        HEALTH_CHECK_TIMEOUT_MS,
      );

      queueLength =
        (waiting ?? 0) + (active ?? 0) + (delayed ?? 0) + (failed ?? 0);
    } catch {
      queueLength = null;
    }

    const overallStatus =
      redisMemoryBytes !== null && dbLatencyMs !== null && queueLength !== null
        ? "healthy"
        : "degraded";

    res.status(200).json({
      success: true,
      message: "Health check completed",
      data: {
        status: overallStatus,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        responseTimeMs: Date.now() - startedAt,
        redis: {
          memoryBytes: redisMemoryBytes,
          connected: redisClient.isOpen,
        },
        database: {
          connected: mongoose.connection.readyState === 1,
          latencyMs: dbLatencyMs,
        },
        queue: {
          name: mailQueue.name,
          length: queueLength,
        },
      },
    });
  },
);

export const HealthRoutes = router;
