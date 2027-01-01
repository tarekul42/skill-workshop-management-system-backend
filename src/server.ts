import type { Server } from "http";
import mongoose from "mongoose";
import app from "./app.js";
import { buildMongooseConnectOptions } from "./app/config/database.config.js";
import envVariables from "./app/config/env.js";
import { connectRedis, redisClient } from "./app/config/redis.config.js";
import { mailQueue } from "./app/jobs/mail.queue.js";
import logger from "./app/utils/logger.js";
import seedSuperAdmin from "./app/utils/seedSuperAdmin.js";

let server: Server;
let isShuttingDown = false;

const SHUTDOWN_TIMEOUT_MS = 15_000;

export let ACTUAL_PORT: number | null = null;

async function gracefulShutdown(exitCode: number) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ msg: "Starting graceful shutdown..." });

  const forceTimer = setTimeout(() => {
    logger.error({ msg: "Shutdown timed out, forcing exit" });
    process.exit(exitCode);
  }, SHUTDOWN_TIMEOUT_MS);
  forceTimer.unref();

  try {
    if (server) {
      if ("closeIdleConnections" in server) {
        (server as { closeIdleConnections: () => void }).closeIdleConnections();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      logger.info({ msg: "HTTP server closed" });
    }

    if (envVariables.MAIL.RUN_WORKER) {
      const { mailWorker } = await import("./app/jobs/mail.worker.js");
      await mailWorker.close();
      logger.info({ msg: "BullMQ worker closed" });
    }

    await mailQueue.close();
    logger.info({ msg: "BullMQ queue closed" });

    await mongoose.connection.close();
    logger.info({ msg: "Mongoose connection closed" });

    if (redisClient && redisClient.isOpen) {
      await redisClient.disconnect();
      logger.info({ msg: "Redis connection closed" });
    }
  } catch (err) {
    logger.error({ msg: "Error during shutdown cleanup", err });
  }

  process.exit(exitCode);
}

const startServer = async () => {
  try {
    logger.info({ msg: "Connecting to database...." });
    await mongoose.connect(
      envVariables.DATABASE_URL,
      buildMongooseConnectOptions(),
    );
    logger.info({ msg: "Connected to Database." });
  } catch (error) {
    logger.error({
      msg: "Failed to connect to database",
      err: error,
    });
    process.exit(1);
  }

  const port = Number(envVariables.PORT);

  try {
    server = app.listen(port, () => {
      ACTUAL_PORT = port;
      process.env.ACTUAL_PORT = String(port);
      logger.info({
        msg: `Skill workshop management system backend is running on port: ${port}`,
      });
    });

    server.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        logger.error({
          msg: `Port ${port} is already in use. Set the PORT environment variable to a different value.`,
        });
      } else {
        logger.error({ msg: "Server error", err: error });
      }
      process.exit(1);
    });
  } catch (error) {
    logger.error({ msg: "Failed to start server", err: error });
    process.exit(1);
  }
};

(async () => {
  try {
    await connectRedis();
  } catch (error) {
    logger.error({
      msg: "Failed to connect to Redis — required for sessions, rate limiting, and auth",
      err: error,
    });
    process.exit(1);
  }
  await startServer();

  try {
    await seedSuperAdmin();
  } catch (seedErr) {
    logger.error({
      msg: "Super admin seeding failed",
      err: seedErr,
    });
    if (envVariables.NODE_ENV === "production") {
      logger.error({
        msg: "Refusing to run in production without a verified super-admin seed",
      });
      process.exit(1);
    }
  }

  if (envVariables.MAIL.RUN_WORKER) {
    await import("./app/jobs/mail.worker.js");
    logger.info({
      msg: "BullMQ mail worker initialized",
      concurrency: envVariables.MAIL.MAIL_WORKER_CONCURRENCY,
      queueingEnabled: envVariables.MAIL.USE_BULLMQ,
    });
    if (!envVariables.MAIL.USE_BULLMQ) {
      logger.warn({
        msg: "RUN_WORKER=true but USE_BULLMQ=false: worker runs, but this process sends email directly",
      });
    }
  } else if (envVariables.MAIL.USE_BULLMQ) {
    logger.warn({
      msg: "USE_BULLMQ=true but RUN_WORKER is not set: email is queued for an external worker process; ensure one is running",
    });
  }
})();

process.on("unhandledRejection", (error) => {
  logger.error({
    msg: "Unhandled Rejection Detected. Server shutting down.",
    err: error,
  });
  gracefulShutdown(1);
});

process.on("uncaughtException", (error) => {
  logger.error({
    msg: "Uncaught Exception Detected. Server shutting down.",
    err: error,
  });
  gracefulShutdown(1);
});

process.on("SIGTERM", () => {
  logger.info({ msg: "SIGTERM received. Shutting down gracefully." });
  gracefulShutdown(0);
});

process.on("SIGINT", () => {
  logger.info({ msg: "SIGINT received. Shutting down gracefully." });
  gracefulShutdown(0);
});
