import { Queue, Worker } from 'bullmq';
import { postgres, databaseUrl } from './db.js';
import { services } from './service.js';
import { publishOutbox, deliverNotification } from './jobs.js';
import { Redis } from 'ioredis';
const db = postgres(databaseUrl());
if (!process.env.REDIS_URL) throw new Error('REDIS_URL is required');
const workerConnection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
const publisherConnection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
const queue = new Queue('stockflow-events', { connection: publisherConnection });
const worker = new Worker('stockflow-events', async job => deliverNotification(db, job.name, job.data), { connection: workerConnection, concurrency: 4 });
worker.on('failed', (job, error) => console.error(JSON.stringify({ event: 'job_failed', jobId: job?.id, message: error.message })));
const onError = (error: Error) => console.error(JSON.stringify({ event: 'queue_error', message: error.message }));
worker.on('error', onError);
queue.on('error', onError);
workerConnection.on('error', onError);
publisherConnection.on('error', onError);
let stopped = false;
const svc = services(db);
async function repeat(name: string, task: () => Promise<unknown>) {
 while (!stopped) {
  try { await task(); } catch (error) { console.error(JSON.stringify({ event: name + '_failed', message: String(error) })); }
  if (!stopped) await new Promise(resolve => setTimeout(resolve, 1000));
 }
}
// Redis outages must not prevent the PostgreSQL reservation expiry sweep.
const running = Promise.all([
 repeat('expiry', async () => { await svc.expireOrders(); await db.query('DELETE FROM sessions WHERE expires_at < now()'); }),
 repeat('outbox', () => publishOutbox(db, queue))
]);
for (const signal of ['SIGTERM','SIGINT']) process.once(signal, () => {
 stopped = true;
 void (async () => { await running; await worker.close(); await queue.close(); await workerConnection.quit(); await publisherConnection.quit(); await db.close(); })();
 setTimeout(() => process.exit(1), 15_000).unref();
});
