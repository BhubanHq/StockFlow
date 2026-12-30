import { randomUUID } from 'node:crypto';
import type { Database, Queryable } from './db.js';
import { requireCondition as check } from './errors.js';
import { hash } from './security.js';
export type Actor = { id: string; role: 'owner' | 'staff' | 'customer'; name?: string; email?: string };
export type Item = { productId: string; quantity: number };
export const staff = (actor: Actor) => actor.role === 'owner' || actor.role === 'staff';
export async function emit(q: Queryable, topic: string, payload: object) {
 await q.query('INSERT INTO outbox(id,topic,payload) VALUES($1,$2,$3)', [randomUUID(), topic, JSON.stringify(payload)]);
}
async function movement(q: Queryable, productId: string, actorId: string | null, orderId: string | null, stock: number, reserved: number, reason: string) {
 await q.query('INSERT INTO stock_movements(id,product_id,actor_id,order_id,stock_delta,reserved_delta,reason) VALUES($1,$2,$3,$4,$5,$6,$7)',
  [randomUUID(), productId, actorId, orderId, stock, reserved, reason]);
}
export async function orderDetail(q: Queryable, id: string, actor?: Actor) {
 const order = (await q.query('SELECT * FROM orders WHERE id=$1', [id])).rows[0];
 check(order && (!actor || staff(actor) || order.user_id === actor.id), 404, 'NOT_FOUND', 'Order not found');
 const items = (await q.query('SELECT i.*, p.name, p.sku FROM order_items i JOIN products p ON p.id=i.product_id WHERE order_id=$1 ORDER BY p.sku', [id])).rows;
 return { ...order, items: items.map(({ unit_cost_cents, ...item }) => actor && !staff(actor) ? item : { ...item, unit_cost_cents }) };
}
export function services(db: Database, reservationMinutes = 15) {
 return {
  async createProduct(actor: Actor, body: { sku: string; name: string; priceCents: number; costCents: number }) {
   check(staff(actor), 403, 'FORBIDDEN', 'Staff access required');
   return (await db.query('INSERT INTO products(id,sku,name,price_cents,cost_cents) VALUES($1,$2,$3,$4,$5) RETURNING *',
    [randomUUID(), body.sku, body.name, body.priceCents, body.costCents])).rows[0];
  },
  async adjustStock(actor: Actor, productId: string, delta: number, reason: string) {
   check(staff(actor), 403, 'FORBIDDEN', 'Staff access required');
   return db.transaction(async q => {
    const product = (await q.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [productId])).rows[0];
    check(product, 404, 'NOT_FOUND', 'Product not found');
    check(product.stock + delta >= product.reserved, 409, 'STOCK_RESERVED', 'Adjustment would remove reserved stock or make stock negative');
    const updated = (await q.query('UPDATE products SET stock=stock+$2 WHERE id=$1 RETURNING *', [productId, delta])).rows[0];
    await movement(q, productId, actor.id, null, delta, 0, reason);
    return updated;
   });
  },
  async createOrder(actor: Actor, key: string, input: Item[]) {
   const items = [...input].sort((a, b) => a.productId.localeCompare(b.productId));
   check(new Set(items.map(x => x.productId)).size === items.length, 400, 'DUPLICATE_PRODUCT', 'Combine duplicate product lines');
   const requestHash = hash(JSON.stringify(items));
   return db.transaction(async q => {
    await q.query('INSERT INTO idempotency_keys(user_id,key,request_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [actor.id, key, requestHash]);
    const existing = (await q.query('SELECT * FROM idempotency_keys WHERE user_id=$1 AND key=$2 FOR UPDATE', [actor.id, key])).rows[0];
    check(existing.request_hash === requestHash, 409, 'IDEMPOTENCY_CONFLICT', 'Key already used with a different request');
    if (existing.order_id) return { replayed: true, order: await orderDetail(q, existing.order_id, actor) };
    const lines = [];
    let total = 0;
    // Lock products in stable order across all operations to reduce deadlocks.
    for (const item of items) {
     const p = (await q.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [item.productId])).rows[0];
     check(p?.active, 404, 'NOT_FOUND', 'Product not found or inactive');
     check(p.stock - p.reserved >= item.quantity, 409, 'INSUFFICIENT_STOCK', `Insufficient stock for ${p.sku}`);
     total += p.price_cents * item.quantity;
     check(total <= 2_000_000_000, 400, 'ORDER_TOO_LARGE', 'Order exceeds supported total');
     lines.push({ ...item, p });
    }
    const id = randomUUID();
    await q.query('INSERT INTO orders(id,user_id,total_cents,expires_at) VALUES($1,$2,$3,$4)',
     [id, actor.id, total, new Date(Date.now() + reservationMinutes * 60_000)]);
    for (const { productId, quantity, p } of lines) {
     await q.query('INSERT INTO order_items VALUES($1,$2,$3,$4,$5)', [id, productId, quantity, p.price_cents, p.cost_cents]);
     await q.query('UPDATE products SET reserved=reserved+$2 WHERE id=$1', [productId, quantity]);
     await movement(q, productId, actor.id, id, 0, quantity, 'Order reserved');
    }
    await q.query('UPDATE idempotency_keys SET order_id=$3 WHERE user_id=$1 AND key=$2', [actor.id, key, id]);
    await emit(q, 'order.created', { orderId: id, userId: actor.id });
    return { replayed: false, order: await orderDetail(q, id, actor) };
   });
  },
  async cancelOrder(actor: Actor, id: string) {
   return db.transaction(async q => {
    const order = (await q.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
    check(order && (staff(actor) || order.user_id === actor.id), 404, 'NOT_FOUND', 'Order not found');
    if (order.status === 'cancelled') return orderDetail(q, id, actor);
    check(order.status === 'pending', 409, 'INVALID_TRANSITION', 'Only pending orders can be cancelled');
    await release(q, order, 'cancelled', actor.id);
    return orderDetail(q, id, actor);
   });
  },
  async transition(actor: Actor, id: string, status: 'shipped' | 'completed') {
   check(staff(actor), 403, 'FORBIDDEN', 'Staff access required');
   return db.transaction(async q => {
    const order = (await q.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
    check(order, 404, 'NOT_FOUND', 'Order not found');
    if (order.status === status) return orderDetail(q, id, actor);
    check(order.status === (status === 'shipped' ? 'paid' : 'shipped'), 409, 'INVALID_TRANSITION', 'Invalid order transition');
    await q.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1', [id, status]);
    await emit(q, `order.${status}`, { orderId: id, userId: order.user_id });
    return orderDetail(q, id, actor);
   });
  },
  async payment(event: { eventId: string; orderId: string; amountCents: number }) {
   return db.transaction(async q => {
    const order = (await q.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [event.orderId])).rows[0];
    check(order, 404, 'NOT_FOUND', 'Order not found');
    const inserted = await q.query("INSERT INTO payment_events(event_id,order_id,amount_cents,outcome) VALUES($1,$2,$3,'ignored') ON CONFLICT DO NOTHING RETURNING event_id",
     [event.eventId, event.orderId, event.amountCents]);
    if (!inserted.rowCount) {
     const prior = (await q.query('SELECT * FROM payment_events WHERE event_id=$1', [event.eventId])).rows[0];
     check(prior.order_id === event.orderId && prior.amount_cents === event.amountCents, 409, 'EVENT_CONFLICT', 'Event ID reused with different payload');
     return { replayed: true, outcome: prior.outcome };
    }
    if (order.status === 'pending' && new Date(order.expires_at).getTime() <= Date.now()) {
     await release(q, order, 'expired', null);
     order.status = 'expired';
    }
    let outcome = 'refund_required';
    if (order.status === 'pending' && order.total_cents === event.amountCents) {
     const items = (await q.query('SELECT * FROM order_items WHERE order_id=$1 ORDER BY product_id', [order.id])).rows;
     for (const item of items) {
      await q.query('UPDATE products SET stock=stock-$2,reserved=reserved-$2 WHERE id=$1', [item.product_id, item.quantity]);
      await movement(q, item.product_id, null, order.id, -item.quantity, -item.quantity, 'Payment captured');
     }
     await q.query("UPDATE orders SET status='paid',updated_at=now() WHERE id=$1", [order.id]);
     outcome = 'applied';
     await emit(q, 'order.paid', { orderId: order.id, userId: order.user_id });
    } else {
     await emit(q, 'payment.refund_required', { orderId: order.id, userId: order.user_id, eventId: event.eventId });
    }
    await q.query('UPDATE payment_events SET outcome=$2 WHERE event_id=$1', [event.eventId, outcome]);
    return { replayed: false, outcome };
   });
  },
  async expireOrders() {
   const candidates = (await db.query("SELECT id FROM orders WHERE status='pending' AND expires_at<=now() ORDER BY expires_at LIMIT 100")).rows;
   let count = 0;
   // One order per transaction keeps product lock acquisition globally ordered.
   for (const candidate of candidates) {
    count += await db.transaction(async q => {
     const order = (await q.query("SELECT * FROM orders WHERE id=$1 AND status='pending' AND expires_at<=now() FOR UPDATE SKIP LOCKED", [candidate.id])).rows[0];
     if (!order) return 0;
     await release(q, order, 'expired', null);
     return 1;
    });
   }
   return count;
  }
 };
}
async function release(q: Queryable, order: any, status: 'cancelled' | 'expired', actorId: string | null) {
 const items = (await q.query('SELECT * FROM order_items WHERE order_id=$1 ORDER BY product_id', [order.id])).rows;
 for (const item of items) {
  await q.query('UPDATE products SET reserved=reserved-$2 WHERE id=$1', [item.product_id, item.quantity]);
  await movement(q, item.product_id, actorId, order.id, 0, -item.quantity, `Order ${status}`);
 }
 await q.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1', [order.id, status]);
 await emit(q, `order.${status}`, { orderId: order.id, userId: order.user_id });
}
