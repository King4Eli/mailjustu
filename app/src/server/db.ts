import mysql, { type Pool, type PoolConnection } from "mysql2/promise";
import type { Config } from "./config";

export type Db = Pool;

export function createDb(config: Config): Db {
  return mysql.createPool({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password(),
    database: config.db.database,
    waitForConnections: true,
    connectionLimit: 10,
    // DATETIME/TIMESTAMP values come back as JS Dates in UTC.
    timezone: "Z",
    dateStrings: false,
    multipleStatements: false,
  });
}

// Typed single-row / multi-row helpers so routes don't repeat the
// `const [[row]] = await pool.query<RowDataPacket[]>(...)` dance.
export async function all<T>(
  db: Db | PoolConnection,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const [rows] = await db.query(sql, params);
  return rows as T[];
}

export async function one<T>(
  db: Db | PoolConnection,
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  const rows = await all<T>(db, sql, params);
  return rows[0];
}

export async function exec(
  db: Db | PoolConnection,
  sql: string,
  params: unknown[] = [],
): Promise<{ insertId: number; affectedRows: number }> {
  const [result] = await db.query(sql, params);
  return result as { insertId: number; affectedRows: number };
}

export async function transaction<T>(
  db: Db,
  fn: (conn: PoolConnection) => Promise<T>,
): Promise<T> {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

export function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === "ER_DUP_ENTRY";
}
