// Optional Postgres persistence (e.g. Neon free tier) for the live deploy.
//
// When DATABASE_URL is set, the whole store snapshot (the same JSON that
// data/store.json holds locally) is kept in one row, and uploaded leave proofs
// are kept as bytes in a second table. Free hosts wipe their disk on every
// deploy/sleep; the database survives, so the live link keeps its data.
// Without DATABASE_URL nothing here runs and the local JSON file is used.

import pg from "pg";

export interface RemotePersistence {
  loadSnapshot(): Promise<string | null>;
  saveSnapshot(json: string): Promise<void>;
  putFile(storagePath: string, data: Buffer): Promise<void>;
  getFile(storagePath: string): Promise<Buffer | null>;
  close(): Promise<void>;
}

/** Connect, create the two tables if missing, and return the persistence API. */
export async function connectPostgres(connectionString: string): Promise<RemotePersistence> {
  // One connection is plenty (saves are already serialized) and keeps us well
  // inside free-tier connection limits.
  const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 30_000 });
  // Neon closes idle connections; a dropped idle client must not crash the server.
  pool.on("error", (err) => console.error("[db] idle client error:", err.message));
  /** Query with one retry: Neon may drop a connection while waking from idle. */
  const query = async <R extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>> => {
    try {
      return await pool.query<R>(text, values);
    } catch (err) {
      const code = (err as { code?: string }).code ?? "";
      const msg = err instanceof Error ? err.message : "";
      const transient = ["ECONNRESET", "EPIPE", "ETIMEDOUT", "57P01", "08006", "08003"].includes(code) || /terminat|Connection ended/i.test(msg);
      if (!transient) throw err;
      return await pool.query<R>(text, values);
    }
  };
  await query(`
    CREATE TABLE IF NOT EXISTS shiftcover_store (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await query(`
    CREATE TABLE IF NOT EXISTS shiftcover_files (
      path TEXT PRIMARY KEY,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  return {
    async loadSnapshot() {
      const r = await query<{ data: string }>("SELECT data FROM shiftcover_store WHERE id = 'main'");
      return r.rows[0]?.data ?? null;
    },
    async saveSnapshot(json) {
      await query(
        `INSERT INTO shiftcover_store (id, data, updated_at) VALUES ('main', $1, now())
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [json],
      );
    },
    async putFile(storagePath, data) {
      await query(
        `INSERT INTO shiftcover_files (path, data) VALUES ($1, $2)
         ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data`,
        [storagePath, data],
      );
    },
    async getFile(storagePath) {
      const r = await query<{ data: Buffer }>("SELECT data FROM shiftcover_files WHERE path = $1", [storagePath]);
      return r.rows[0]?.data ?? null;
    },
    async close() { await pool.end(); },
  };
}
