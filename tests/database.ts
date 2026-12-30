import { PGlite } from '@electric-sql/pglite';
import { postgres, type Database, type Queryable, type Result } from '../src/db.js';
export async function testDatabase(): Promise<Database> {
 if (process.env.TEST_DATABASE_URL) {
  const url = new URL(process.env.TEST_DATABASE_URL);
  if (!url.pathname.endsWith('_test')) throw new Error('Refusing destructive tests: database name must end with _test');
  return postgres(url.toString());
 }
 const pg = new PGlite();
 await pg.waitReady;
 const adapt = (q: any): Queryable => ({
  async query(sql: string, params?: any[]): Promise<Result> {
   const result = params ? await q.query(sql, params) : (await q.exec(sql)).at(-1);
   return { rows: result?.rows || [], rowCount: result?.affectedRows || result?.rows?.length || 0 };
  }
 });
 return { ...adapt(pg), transaction: fn => pg.transaction(q => fn(adapt(q))), close: () => pg.close() };
}
