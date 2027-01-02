import dotenv from "dotenv";

dotenv.config();

interface IEnvConfig {
  PORT: string;
  NODE_ENV: string;
  DATABASE_URL: string;
  BCRYPT_SALT_ROUND: number;
  DB: {
    DB_MAX_POOL_SIZE: number;
    DB_MIN_POOL_SIZE: number;
    DB_SERVER_SELECTION_TIMEOUT_MS: number;
    DB_SOCKET_TIMEOUT_MS: number;
    DB_IP_FAMILY: 4 | 6 | undefined;
  };
  JWT_ACCESS_SECRET: string;
  JWT_ACCESS_EXPIRES: string;
  JWT_REFRESH_SECRET: string;
  JWT_REFRESH_EXPIRES: string;
  SUPER_ADMIN_EMAIL: string;
  SUPER_ADMIN_PASSWORD: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_CALLBACK_URL: string;
  EXPRESS_SESSION_SECRET: string;
  COOKIE_SAMESITE: "strict" | "lax" | "none";
  FRONTEND_URL: string;
  BACKEND_URL: {
    BACKEND_DEV_URL: string;
    BACKEND_PROD_URL: string;
  };
  SSL: {
    SSL_STORE_ID: string;
    SSL_STORE_PASS: string;
    SSL_PAYMENT_API: string;
    SSL_VALIDATION_API: string;
    SSL_IPN_URL: string;
    SSL_SUCCESS_BACKEND_URL: string;
    SSL_FAIL_BACKEND_URL: string;
    SSL_CANCEL_BACKEND_URL: string;
    SSL_SUCCESS_FRONTEND_URL: string;
    SSL_FAIL_FRONTEND_URL: string;
    SSL_CANCEL_FRONTEND_URL: string;
  };
  CLOUDINARY: {
    CLOUDINARY_CLOUD_NAME: string;
    CLOUDINARY_API_KEY: string;
    CLOUDINARY_API_SECRET: string;
  };
  EMAIL_SENDER: {
    SMTP_USER: string;
    SMTP_PASS: string;
    SMTP_PORT: string;
    SMTP_HOST: string;
    SMTP_FROM: string;
  };
  REDIS: {
    REDIS_HOST: string;
    REDIS_PORT: string;
    REDIS_USERNAME: string;
    REDIS_PASSWORD: string;
    REDIS_TLS: boolean;
  };
  MAIL: {
    USE_BULLMQ: boolean;
    RUN_WORKER: boolean;
    MAIL_WORKER_CONCURRENCY: number;
    MAIL_QUEUE_ADD_TIMEOUT_MS: number;
  };
  RATE_LIMIT: {
    RATE_LIMIT_PUBLIC_PER_MIN: number;
    RATE_LIMIT_PUBLIC_WRITE_PER_MIN: number;
    RATE_LIMIT_GENERAL_PER_MIN: number;
  };
  CSRF_SECRET: string;
  RESET_PASSWORD_SECRET: string;
  METRICS_API_KEY: string;
}

/**
 * Parses an optional positive-integer env var. Unset/empty returns the
 * default; a set-but-invalid value throws at boot instead of silently
 * running with a pool/timeout the operator did not ask for.
 */
export const parsePositiveIntEnv = (
  name: string,
  rawValue: string | undefined,
  defaultValue: number,
): number => {
  if (rawValue === undefined || rawValue.trim() === "") return defaultValue;
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${name} must be a positive integer (got: ${rawValue})`,
    );
  }
  return value;
};

/**
 * Parses an optional boolean env var ("true"/"1"/"false"/"0").
 * Unset/empty returns the default; anything else throws at boot so a
 * typo like USE_BULLMQ=yes cannot silently disable queueing.
 */
export const parseBooleanEnv = (
  name: string,
  rawValue: string | undefined,
  defaultValue: boolean,
): boolean => {
  if (rawValue === undefined || rawValue.trim() === "") return defaultValue;
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(
    `${name} must be true/false/1/0 (got: ${rawValue})`,
  );
};

/**
 * Parses COOKIE_SAMESITE. Explicit strict/lax/none wins. Unset defaults
 * to "none" in production — the deployed frontend and API live on
 * different sites (separate vercel.app subdomains are cross-site), so
 * "lax" cookies are withheld on cross-site POSTs and CSRF validation
 * always fails. Non-production defaults to "lax".
 */
export const parseCookieSameSite = (
  rawValue: string | undefined,
  nodeEnv: string | undefined,
): "strict" | "lax" | "none" => {
  const raw = rawValue?.trim().toLowerCase();
  if (raw === "strict" || raw === "lax" || raw === "none") return raw;
  return nodeEnv === "production" ? "none" : "lax";
};

export interface IMailConfig {
  USE_BULLMQ: boolean;
  RUN_WORKER: boolean;
  MAIL_WORKER_CONCURRENCY: number;
  MAIL_QUEUE_ADD_TIMEOUT_MS: number;
}

/**
 * Resolves mail queue/worker settings.
 *
 * Queueing defaults ON when this process runs the worker (RUN_WORKER=true):
 * queued mail then always has a consumer, and requests stop paying SMTP
 * latency. Explicit USE_BULLMQ=false opts back into direct sends;
 * USE_BULLMQ=true without RUN_WORKER means an external worker process
 * consumes the queue. With neither set (serverless), mail sends directly.
 */
export const resolveMailConfig = (
  env: Record<string, string | undefined>,
): IMailConfig => {
  const runWorker = parseBooleanEnv("RUN_WORKER", env.RUN_WORKER, false);
  const concurrency = parsePositiveIntEnv(
    "MAIL_WORKER_CONCURRENCY",
    env.MAIL_WORKER_CONCURRENCY,
    // 5 parallel SMTP sends is a modest burst for typical providers
    // (and was the previous hardcoded value); raise for a dedicated
    // transactional provider, lower if the provider rate-limits.
    5,
  );
  if (concurrency > 50) {
    throw new Error(
      `MAIL_WORKER_CONCURRENCY must not exceed 50 (got: ${concurrency})`,
    );
  }
  const queueAddTimeoutMs = parsePositiveIntEnv(
    "MAIL_QUEUE_ADD_TIMEOUT_MS",
    env.MAIL_QUEUE_ADD_TIMEOUT_MS,
    2_000,
  );
  if (queueAddTimeoutMs > 30_000) {
    throw new Error(
      `MAIL_QUEUE_ADD_TIMEOUT_MS must not exceed 30000 (got: ${queueAddTimeoutMs})`,
    );
  }
  return {
    USE_BULLMQ: parseBooleanEnv("USE_BULLMQ", env.USE_BULLMQ, runWorker),
    RUN_WORKER: runWorker,
    MAIL_WORKER_CONCURRENCY: concurrency,
    MAIL_QUEUE_ADD_TIMEOUT_MS: queueAddTimeoutMs,
  };
};

export interface IRateLimitConfig {
  RATE_LIMIT_PUBLIC_PER_MIN: number;
  RATE_LIMIT_PUBLIC_WRITE_PER_MIN: number;
  RATE_LIMIT_GENERAL_PER_MIN: number;
}

/**
 * Resolves the configurable rate limits (requests per minute per
 * IP+path; see utils/rateLimiter.ts).
 *
 * Public catalog GETs are Redis-cached and cheap, and their traffic
 * concentrates on shared IPs (office/campus NAT, and the frontend's
 * server-side prefetch egress IP serving every visitor), so the old
 * 10/min cap 429'd legitimate browsing. 300/min = 5 req/s per IP+path
 * leaves NAT/prefetch headroom while still bounding scraping; the
 * load test measured >4,000 cached req/s on one instance, so this is
 * an abuse bound, not a capacity limit. Public writes (contact form,
 * payment callbacks) stay at the previous strict 10/min.
 *
 * generalLimiter stacks in front of every /api route, so it must not
 * sit below the public limit or it silently re-caps the catalog; that
 * misconfiguration throws at boot instead.
 */
export const resolveRateLimitConfig = (
  env: Record<string, string | undefined>,
): IRateLimitConfig => {
  const publicPerMin = parsePositiveIntEnv(
    "RATE_LIMIT_PUBLIC_PER_MIN",
    env.RATE_LIMIT_PUBLIC_PER_MIN,
    300,
  );
  if (publicPerMin > 10_000) {
    throw new Error(
      `RATE_LIMIT_PUBLIC_PER_MIN must not exceed 10000 (got: ${publicPerMin})`,
    );
  }
  const publicWritePerMin = parsePositiveIntEnv(
    "RATE_LIMIT_PUBLIC_WRITE_PER_MIN",
    env.RATE_LIMIT_PUBLIC_WRITE_PER_MIN,
    10,
  );
  if (publicWritePerMin > 1_000) {
    throw new Error(
      `RATE_LIMIT_PUBLIC_WRITE_PER_MIN must not exceed 1000 (got: ${publicWritePerMin})`,
    );
  }
  const generalPerMin = parsePositiveIntEnv(
    "RATE_LIMIT_GENERAL_PER_MIN",
    env.RATE_LIMIT_GENERAL_PER_MIN,
    600,
  );
  if (generalPerMin > 20_000) {
    throw new Error(
      `RATE_LIMIT_GENERAL_PER_MIN must not exceed 20000 (got: ${generalPerMin})`,
    );
  }
  if (generalPerMin < publicPerMin) {
    throw new Error(
      `RATE_LIMIT_GENERAL_PER_MIN (${generalPerMin}) must be at least RATE_LIMIT_PUBLIC_PER_MIN (${publicPerMin}); the general limiter stacks in front of the public limiter and would silently re-cap it`,
    );
  }
  return {
    RATE_LIMIT_PUBLIC_PER_MIN: publicPerMin,
    RATE_LIMIT_PUBLIC_WRITE_PER_MIN: publicWritePerMin,
    RATE_LIMIT_GENERAL_PER_MIN: generalPerMin,
  };
};

export const parseIpFamilyEnv = (
  rawValue: string | undefined,
): 4 | 6 | undefined => {
  if (rawValue === undefined || rawValue.trim() === "") return undefined;
  if (rawValue.trim() === "4") return 4;
  if (rawValue.trim() === "6") return 6;
  throw new Error(`DB_IP_FAMILY must be 4 or 6 (got: ${rawValue})`);
};

const loadEnvVariables = (): IEnvConfig => {
  const requiredEnvVariables: string[] = [
    "PORT",
    "NODE_ENV",
    "DATABASE_URL",
    "BCRYPT_SALT_ROUND",
    "JWT_ACCESS_SECRET",
    "JWT_ACCESS_EXPIRES",
    "JWT_REFRESH_SECRET",
    "JWT_REFRESH_EXPIRES",
    "SUPER_ADMIN_EMAIL",
    "SUPER_ADMIN_PASSWORD",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_CALLBACK_URL",
    "EXPRESS_SESSION_SECRET",
    "FRONTEND_URL",
    "BACKEND_DEV_URL",
    "BACKEND_PROD_URL",
    "SSL_STORE_ID",
    "SSL_STORE_PASS",
    "SSL_PAYMENT_API",
    "SSL_VALIDATION_API",
    "SSL_IPN_URL",
    "SSL_SUCCESS_BACKEND_URL",
    "SSL_FAIL_BACKEND_URL",
    "SSL_CANCEL_BACKEND_URL",
    "SSL_SUCCESS_FRONTEND_URL",
    "SSL_FAIL_FRONTEND_URL",
    "SSL_CANCEL_FRONTEND_URL",
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
    "SMTP_USER",
    "SMTP_PASS",
    "SMTP_PORT",
    "SMTP_HOST",
    "SMTP_FROM",
    "REDIS_HOST",
    "REDIS_PORT",
    "CSRF_SECRET",
  ];

  if (process.env.NODE_ENV !== "test") {
    requiredEnvVariables.push("RESET_PASSWORD_SECRET", "METRICS_API_KEY");
  }

  if (process.env.NODE_ENV === "production") {
    requiredEnvVariables.push("REDIS_USERNAME", "REDIS_PASSWORD");
  }

  requiredEnvVariables.forEach((envVariables) => {
    if (!process.env[envVariables]) {
      throw new Error(
        `Required environment variable ${envVariables} is not defined`,
      );
    }
  });

  return {
    PORT: process.env.PORT as string,
    NODE_ENV: process.env.NODE_ENV as string,
    DATABASE_URL: process.env.DATABASE_URL as string,
    BCRYPT_SALT_ROUND: (() => {
      const rounds = Number(process.env.BCRYPT_SALT_ROUND);
      if (Number.isNaN(rounds) || rounds < 10) {
        throw new Error(
          `BCRYPT_SALT_ROUND must be at least 10 (got: ${process.env.BCRYPT_SALT_ROUND})`,
        );
      }
      return rounds;
    })(),
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET as string,
    JWT_ACCESS_EXPIRES: process.env.JWT_ACCESS_EXPIRES as string,
    JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET as string,
    JWT_REFRESH_EXPIRES: process.env.JWT_REFRESH_EXPIRES as string,
    SUPER_ADMIN_EMAIL: process.env.SUPER_ADMIN_EMAIL as string,
    SUPER_ADMIN_PASSWORD: process.env.SUPER_ADMIN_PASSWORD as string,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID as string,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET as string,
    GOOGLE_CALLBACK_URL: process.env.GOOGLE_CALLBACK_URL as string,
    EXPRESS_SESSION_SECRET: process.env.EXPRESS_SESSION_SECRET as string,
    COOKIE_SAMESITE: parseCookieSameSite(
      process.env.COOKIE_SAMESITE,
      process.env.NODE_ENV,
    ),
    FRONTEND_URL: process.env.FRONTEND_URL as string,
    DB: (() => {
      // Defaults sized for a single Bun/Express instance: the driver
      // default maxPoolSize (100) multiplies per instance against Atlas
      // connection limits, while 20 concurrent queries is well above
      // what one instance's request handlers can keep busy. Raise via
      // env when scaling instances or moving to a larger cluster tier.
      const maxPoolSize = parsePositiveIntEnv(
        "DB_MAX_POOL_SIZE",
        process.env.DB_MAX_POOL_SIZE,
        20,
      );
      const minPoolSize = parsePositiveIntEnv(
        "DB_MIN_POOL_SIZE",
        process.env.DB_MIN_POOL_SIZE,
        2,
      );
      if (minPoolSize > maxPoolSize) {
        throw new Error(
          `DB_MIN_POOL_SIZE (${minPoolSize}) must not exceed DB_MAX_POOL_SIZE (${maxPoolSize})`,
        );
      }
      return {
        DB_MAX_POOL_SIZE: maxPoolSize,
        DB_MIN_POOL_SIZE: minPoolSize,
        // Fail fast (driver default is 30s) so a DB outage surfaces as a
        // quick 500/health failure instead of hanging every request.
        DB_SERVER_SELECTION_TIMEOUT_MS: parsePositiveIntEnv(
          "DB_SERVER_SELECTION_TIMEOUT_MS",
          process.env.DB_SERVER_SELECTION_TIMEOUT_MS,
          5_000,
        ),
        DB_SOCKET_TIMEOUT_MS: parsePositiveIntEnv(
          "DB_SOCKET_TIMEOUT_MS",
          process.env.DB_SOCKET_TIMEOUT_MS,
          45_000,
        ),
        DB_IP_FAMILY: parseIpFamilyEnv(process.env.DB_IP_FAMILY),
      };
    })(),
    BACKEND_URL: {
      BACKEND_DEV_URL: process.env.BACKEND_DEV_URL as string,
      BACKEND_PROD_URL: process.env.BACKEND_PROD_URL as string,
    },
    SSL: {
      SSL_STORE_ID: process.env.SSL_STORE_ID as string,
      SSL_STORE_PASS: process.env.SSL_STORE_PASS as string,
      SSL_PAYMENT_API: process.env.SSL_PAYMENT_API as string,
      SSL_VALIDATION_API: process.env.SSL_VALIDATION_API as string,
      SSL_IPN_URL: process.env.SSL_IPN_URL as string,
      SSL_SUCCESS_BACKEND_URL: process.env.SSL_SUCCESS_BACKEND_URL as string,
      SSL_FAIL_BACKEND_URL: process.env.SSL_FAIL_BACKEND_URL as string,
      SSL_CANCEL_BACKEND_URL: process.env.SSL_CANCEL_BACKEND_URL as string,
      SSL_SUCCESS_FRONTEND_URL: process.env.SSL_SUCCESS_FRONTEND_URL as string,
      SSL_FAIL_FRONTEND_URL: process.env.SSL_FAIL_FRONTEND_URL as string,
      SSL_CANCEL_FRONTEND_URL: process.env.SSL_CANCEL_FRONTEND_URL as string,
    },
    CLOUDINARY: {
      CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME as string,
      CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY as string,
      CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET as string,
    },
    EMAIL_SENDER: {
      SMTP_USER: process.env.SMTP_USER as string,
      SMTP_PASS: process.env.SMTP_PASS as string,
      SMTP_PORT: process.env.SMTP_PORT as string,
      SMTP_HOST: process.env.SMTP_HOST as string,
      SMTP_FROM: process.env.SMTP_FROM as string,
    },
    REDIS: {
      REDIS_HOST: process.env.REDIS_HOST as string,
      REDIS_PORT: process.env.REDIS_PORT as string,
      REDIS_USERNAME: process.env.REDIS_USERNAME ?? "",
      REDIS_PASSWORD: process.env.REDIS_PASSWORD ?? "",
      REDIS_TLS:
        process.env.REDIS_TLS === "true" || process.env.REDIS_TLS === "1",
    },
    MAIL: resolveMailConfig(process.env),
    RATE_LIMIT: resolveRateLimitConfig(process.env),
    CSRF_SECRET: process.env.CSRF_SECRET as string,
    RESET_PASSWORD_SECRET:
      (process.env.RESET_PASSWORD_SECRET as string) ||
      (process.env.NODE_ENV === "test"
        ? "test-reset-secret-for-unit-tests-only-32c"
        : ""),
    METRICS_API_KEY:
      (process.env.METRICS_API_KEY as string) ||
      (process.env.NODE_ENV === "test"
        ? "test-metrics-key-for-unit-tests"
        : ""),
  };
};

const envVariables: IEnvConfig = loadEnvVariables();

export default envVariables;
