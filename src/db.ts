import 'dotenv/config';
import pg from 'pg';
export interface Result<T = any> { rows: T[]; rowCount: number | null }
export interface Queryable { query(text: string, params?: any[]): Promise<Result> }
export interface Database extends Queryable { transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>; close(): Promise<void> }
export function postgres(url: string): Database {
 const pool = new pg.Pool({ connectionString: url, max: 20, connectionTimeoutMillis: 5000 });
 pool.on('error', err => console.error(JSON.stringify({ event: 'database_pool_error', message: err.message })));
 return {
  query: (text, params) => pool.query(text, params),
  async transaction(fn) {
   const client = await pool.connect();
   try { await client.query('BEGIN'); const value = await fn(client); await client.query('COMMIT'); return value; }
   catch (error) { await client.query('ROLLBACK'); throw error; }
   finally { client.release(); }
  },
  close: () => pool.end()
 };
}
export function databaseUrl() {
 if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
 return process.env.DATABASE_URL;
}
