// Runs before every integration test file: point the application's database client at the test DB.
import "dotenv/config";
import os from "node:os";
import path from "node:path";
import { assertSafeTestDatabase } from "./test-db-guard";

// Throws (and aborts the file) unless TEST_DATABASE_URL is a *_test database in a different
// project from DATABASE_URL. Checked before DATABASE_URL is replaced below.
assertSafeTestDatabase(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL);

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
// The app config rejects TEST_DATABASE_URL === DATABASE_URL; inside the test process only one database exists.
delete process.env.TEST_DATABASE_URL;
process.env.APP_ENV = "test";
process.env.LOG_LEVEL = "silent";
// Small pool: the Supabase session pooler caps clients per project. At least 2, or the concurrency tests
// (simultaneous checkouts, refunds, claims) would run one after another and prove nothing.
if (!(Number(process.env.DB_POOL_MAX) >= 2)) process.env.DB_POOL_MAX = "3";
// Uploads made by tests go to a throwaway folder, never the development `storage/uploads`.
process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), "luxe-ecom-integration-uploads");
process.env.STORAGE_DRIVER = "local";
