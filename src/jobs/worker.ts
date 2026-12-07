/**
 * Background worker entry point (D-049): `npm run worker` (tsx with the react-server condition,
 * because the services import "server-only"). A long-running Node process, separate from Next.js.
 *
 * The pool is kept small (default 2 connections) so the worker never exhausts the Supabase pooler;
 * it is set before the database client is loaded.
 */
import "dotenv/config";

process.env.DB_POOL_MAX ??= "2";

const { runWorker } = await import("./run-worker");
await runWorker();
