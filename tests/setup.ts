/**
 * Test preload (wired in bunfig.toml).
 *
 * 1. Supplies safe dummy environment values so `bun test` works on a fresh
 *    clone without a hand-made `.env`. Only variables that are not already
 *    set are filled in — real env (e.g. CI secrets) always wins. Production
 *    env validation in src/app/config/env.ts is untouched.
 * 2. Probes whether the in-memory `mongod` binary can actually start on this
 *    machine. If it cannot (incompatible binary, missing libs, ...), suites
 *    that need in-memory Mongo skip cleanly via `describe.skipIf` instead of
 *    timing out in `beforeAll`. Set TEST_IN_MEMORY_MONGO=available or
 *    =unavailable to skip the probe and force either behaviour.
 */

process.env.NODE_ENV ??= "test";

const testEnvDefaults: Record<string, string> = {
  PORT: "5000",
  DATABASE_URL: "mongodb://127.0.0.1:27017/skill-workshop-test",
  BCRYPT_SALT_ROUND: "10",
  JWT_ACCESS_SECRET: "test-jwt-access-secret-for-local-tests-only-01",
  JWT_ACCESS_EXPIRES: "15m",
  JWT_REFRESH_SECRET: "test-jwt-refresh-secret-for-local-tests-only-02",
  JWT_REFRESH_EXPIRES: "7d",
  SUPER_ADMIN_EMAIL: "admin@skill-workshop.test",
  SUPER_ADMIN_PASSWORD: "Test-Admin-Password-123!",
  GOOGLE_CLIENT_ID: "test-google-client-id",
  GOOGLE_CLIENT_SECRET: "test-google-client-secret-for-local-tests",
  GOOGLE_CALLBACK_URL: "http://localhost:5000/api/v1/auth/google/callback",
  EXPRESS_SESSION_SECRET: "test-session-secret-for-local-tests-only-03",
  FRONTEND_URL: "http://localhost:3000",
  BACKEND_DEV_URL: "http://localhost:5000",
  BACKEND_PROD_URL: "http://localhost:5000",
  SSL_STORE_ID: "test-ssl-store",
  SSL_STORE_PASS: "test-ssl-store-pass",
  SSL_PAYMENT_API: "https://sandbox.sslcommerz.com/gwprocess/v4/api.php",
  SSL_VALIDATION_API:
    "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php",
  SSL_IPN_URL: "http://localhost:5000/api/v1/payment/ipn",
  SSL_SUCCESS_BACKEND_URL: "http://localhost:5000/api/v1/payment/success",
  SSL_FAIL_BACKEND_URL: "http://localhost:5000/api/v1/payment/fail",
  SSL_CANCEL_BACKEND_URL: "http://localhost:5000/api/v1/payment/cancel",
  SSL_SUCCESS_FRONTEND_URL: "http://localhost:3000/payment/success",
  SSL_FAIL_FRONTEND_URL: "http://localhost:3000/payment/fail",
  SSL_CANCEL_FRONTEND_URL: "http://localhost:3000/payment/cancel",
  CLOUDINARY_CLOUD_NAME: "test-cloud",
  CLOUDINARY_API_KEY: "test-cloudinary-key",
  CLOUDINARY_API_SECRET: "test-cloudinary-secret-for-local-tests",
  SMTP_USER: "test@skill-workshop.test",
  SMTP_PASS: "test-smtp-pass",
  SMTP_PORT: "587",
  SMTP_HOST: "localhost",
  SMTP_FROM: "Skill Workshop <test@skill-workshop.test>",
  REDIS_HOST: "127.0.0.1",
  REDIS_PORT: "6379",
  CSRF_SECRET: "test-csrf-secret-for-local-tests-only-04",
  RESET_PASSWORD_SECRET: "test-reset-secret-for-local-tests-only-05",
  METRICS_API_KEY: "test-metrics-key-for-local-tests",
};

for (const [key, value] of Object.entries(testEnvDefaults)) {
  process.env[key] ??= value;
}

const probeInMemoryMongo = async (): Promise<void> => {
  if (process.env.TEST_IN_MEMORY_MONGO) return;

  try {
    const { MongoMemoryServer } = await import("mongodb-memory-server");
    const server = await Promise.race([
      MongoMemoryServer.create(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("in-memory mongod start timed out (60s)")),
          60_000,
        ),
      ),
    ]);
    await server.stop();
    process.env.TEST_IN_MEMORY_MONGO = "available";
  } catch (error) {
    process.env.TEST_IN_MEMORY_MONGO = "unavailable";
    // eslint-disable-next-line no-console -- test harness diagnostics, before app logger exists
    console.warn(
      "\n[test setup] In-memory MongoDB cannot start on this machine, so " +
        "suites that need it will be skipped (unit suites still run). " +
        "This usually means the downloaded mongod binary is incompatible " +
        "with this environment. CI provides Mongo/Redis services and runs " +
        "the full suite.\n" +
        `[test setup] Probe error: ${
          error instanceof Error ? error.message : String(error)
        }\n`,
    );
  }
};

await probeInMemoryMongo();

export {};
