import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { postgres, databaseUrl, type Database } from './db.js';
export async function migrate(db: Database) {
 await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
 for (const name of (await readdir('migrations')).filter(x => x.endsWith('.sql')).sort()) {
  await db.transaction(async q => {
   // Serializes simultaneous migration runners.
   await q.query('LOCK TABLE schema_migrations IN EXCLUSIVE MODE');
   if ((await q.query('SELECT name FROM schema_migrations WHERE name=$1', [name])).rowCount) return;
   await q.query(await readFile(`migrations/${name}`, 'utf8'));
   await q.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
  });
 }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const db = postgres(databaseUrl());
 try { await migrate(db); console.log('Migrations applied'); } finally { await db.close(); }
}
