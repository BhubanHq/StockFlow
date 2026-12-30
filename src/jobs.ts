import type { Database } from './db.js';
export interface Publisher { add(name: string, data: any, opts: any): Promise<any> }
export async function publishOutbox(db: Database, queue: Publisher) {
 // Publish then mark: a crash between these steps produces a retry, never a lost event.
 const events = (await db.query('SELECT * FROM outbox WHERE published_at IS NULL ORDER BY created_at,id LIMIT 100')).rows;
 for (const event of events) {
  await queue.add(event.topic, { ...event.payload, eventId: event.id }, { jobId: event.id, attempts: 5, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 1000, removeOnFail: 5000 });
  await db.query('UPDATE outbox SET published_at=now() WHERE id=$1', [event.id]);
 }
 return events.length;
}
export async function deliverNotification(db: Database, topic: string, data: { eventId: string; userId: string; orderId: string }) {
 // Unique event ID makes delivery idempotent, even if Redis history was removed.
 await db.query('INSERT INTO notifications(event_id,user_id,message) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
  [data.eventId, data.userId, `${topic.replaceAll('.', ' ')} · ${data.orderId.slice(0,8)}`]);
}
