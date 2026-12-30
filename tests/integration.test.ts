import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest';
import request from 'supertest';
import { randomUUID, createHmac } from 'node:crypto';
import { testDatabase } from './database.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { services } from '../src/service.js';
import { hash, passwordHash } from '../src/security.js';
import { publishOutbox, deliverNotification } from '../src/jobs.js';
import type { Database } from '../src/db.js';
let db: Database, app: ReturnType<typeof createApp>, svc: ReturnType<typeof services>;
const owner = { id: randomUUID(), role: 'owner' as const };
const customer = { id: randomUUID(), role: 'customer' as const };
const stranger = { id: randomUUID(), role: 'customer' as const };
const tokens = ['a'.repeat(64),'b'.repeat(64),'c'.repeat(64)];
const auth = (i = 1) => ({ Authorization: `Bearer ${tokens[i]}` });
const secret = 'test-webhook-secret-32-characters-long';
let password: string;
beforeAll(async () => { db=await testDatabase(); await migrate(db); svc=services(db); app=createApp(db,{webhookSecret:secret,quiet:true}); password=await passwordHash('testing-password-123'); },60_000);
beforeEach(async () => {
 await db.query('TRUNCATE notifications,outbox,payment_events,idempotency_keys,stock_movements,order_items,orders,products,sessions,users CASCADE');
 for (const [i,u] of [owner,customer,stranger].entries()) {
  await db.query('INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,$3,$4,$5)',[u.id,`user${i}@test.local`,`User ${i}`,password,u.role]);
  await db.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",[hash(tokens[i]!),u.id]);
 }
});
afterAll(async()=>{await db?.close();});
async function product(stock=10,sku=randomUUID()) {
 const p=await svc.createProduct(owner,{sku,name:'Keyboard',priceCents:15000,costCents:9000});
 if(stock) await svc.adjustStock(owner,p.id,stock,'Supplier receipt');
 return p;
}
async function order(productId: string,quantity=1,key=randomUUID()) { return svc.createOrder(customer,key,[{productId,quantity}]); }
const inventory=async(id:string)=>(await db.query('SELECT * FROM products WHERE id=$1',[id])).rows[0];
async function pay(orderId:string,amountCents=15000,eventId=randomUUID()) {return svc.payment({orderId,amountCents,eventId});}
describe('StockFlow business invariants',()=>{
 it('reserves stock and snapshots unit price and cost',async()=>{
  const p=await product(); const result=await order(p.id,2);
  expect(result.order.total_cents).toBe(30000); expect((await inventory(p.id)).reserved).toBe(2);
  expect(result.order.items[0]).not.toHaveProperty('unit_cost_cents');
  await db.query('UPDATE products SET price_cents=20000,cost_cents=12000 WHERE id=$1',[p.id]);
  const item=(await db.query('SELECT * FROM order_items')).rows[0];expect(item.unit_price_cents).toBe(15000);expect(item.unit_cost_cents).toBe(9000);
 });
 it('rolls back the entire order if any line has insufficient stock',async()=>{
  const a=await product(10),b=await product(0);
  await expect(svc.createOrder(customer,randomUUID(),[{productId:a.id,quantity:2},{productId:b.id,quantity:1}])).rejects.toMatchObject({code:'INSUFFICIENT_STOCK'});
  expect((await inventory(a.id)).reserved).toBe(0);expect((await db.query('SELECT * FROM orders')).rows).toHaveLength(0);expect((await db.query('SELECT * FROM idempotency_keys')).rows).toHaveLength(0);
 });
 it('returns the same order when a request is retried',async()=>{
  const p=await product();const key=randomUUID();const first=await order(p.id,2,key),second=await order(p.id,2,key);
  expect(second.replayed).toBe(true);expect(second.order.id).toBe(first.order.id);expect((await inventory(p.id)).reserved).toBe(2);
 });
 it('rejects an idempotency key reused with a different body',async()=>{
  const p=await product();const key=randomUUID();await order(p.id,1,key);
  await expect(order(p.id,2,key)).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
 });
 it('releases a cancelled reservation exactly once',async()=>{
  const p=await product();const {order:o}=await order(p.id,3);await svc.cancelOrder(customer,o.id);await svc.cancelOrder(customer,o.id);
  expect(await inventory(p.id)).toMatchObject({stock:10,reserved:0});
  expect((await db.query("SELECT * FROM stock_movements WHERE reason='Order cancelled'")).rows).toHaveLength(1);
 });
 it('does not allow removal of reserved stock',async()=>{
  const p=await product(5);await order(p.id,3);
  await expect(svc.adjustStock(owner,p.id,-3,'Damaged goods')).rejects.toMatchObject({code:'STOCK_RESERVED'});
  expect(await inventory(p.id)).toMatchObject({stock:5,reserved:3});
 });
 it('applies duplicate payment events once',async()=>{
  const p=await product();const {order:o}=await order(p.id);const event=randomUUID();await pay(o.id,15000,event);
  expect(await pay(o.id,15000,event)).toEqual({replayed:true,outcome:'applied'});
  expect(await inventory(p.id)).toMatchObject({stock:9,reserved:0});
 });
 it('flags incorrect amounts without consuming stock',async()=>{
  const p=await product();const {order:o}=await order(p.id);
  expect((await pay(o.id,1)).outcome).toBe('refund_required');expect(await inventory(p.id)).toMatchObject({stock:10,reserved:1});
 });
 it('flags an additional payment with a distinct event ID',async()=>{
  const p=await product();const {order:o}=await order(p.id);await pay(o.id);
  expect((await pay(o.id)).outcome).toBe('refund_required');expect((await inventory(p.id)).stock).toBe(9);
 });
 it('expires reservations and rejects late payment without overselling',async()=>{
  const p=await product();const {order:o}=await order(p.id);
  await db.query("UPDATE orders SET expires_at=now()-interval '1 minute' WHERE id=$1",[o.id]);
  expect((await pay(o.id)).outcome).toBe('refund_required');expect(await inventory(p.id)).toMatchObject({stock:10,reserved:0});
  expect((await db.query('SELECT status FROM orders WHERE id=$1',[o.id])).rows[0].status).toBe('expired');
 });
 it('the expiry sweep is safe to rerun',async()=>{
  const p=await product();const {order:o}=await order(p.id,2);
  await db.query("UPDATE orders SET expires_at=now()-interval '1 minute' WHERE id=$1",[o.id]);
  expect(await svc.expireOrders()).toBe(1);expect(await svc.expireOrders()).toBe(0);expect((await inventory(p.id)).reserved).toBe(0);
 });
 it('enforces paid → shipped → completed transitions',async()=>{
  const p=await product();const {order:o}=await order(p.id);
  await expect(svc.transition(owner,o.id,'shipped')).rejects.toMatchObject({code:'INVALID_TRANSITION'});
  await pay(o.id);await svc.transition(owner,o.id,'shipped');expect((await svc.transition(owner,o.id,'completed')).status).toBe('completed');
  await expect(svc.cancelOrder(customer,o.id)).rejects.toMatchObject({code:'INVALID_TRANSITION'});
 });
 it('never reserves more than ten units across 100 competing requests',async()=>{
  const p=await product(10);
  const results=await Promise.allSettled(Array.from({length:100},()=>order(p.id)));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(10);expect((await inventory(p.id)).reserved).toBe(10);
 },30_000);
 it('concurrent requests with the same key produce one order',async()=>{
  const p=await product(10);const key=randomUUID();
  const results=await Promise.all(Array.from({length:10},()=>order(p.id,1,key)));
  expect(new Set(results.map(r=>r.order.id)).size).toBe(1);expect((await inventory(p.id)).reserved).toBe(1);
 });
 it('leaves an outbox event pending after a publisher failure',async()=>{
  const p=await product();await order(p.id);
  await expect(publishOutbox(db,{add:async()=>{throw new Error('Redis unavailable');}})).rejects.toThrow('Redis unavailable');
  expect((await db.query('SELECT * FROM outbox WHERE published_at IS NULL')).rows).toHaveLength(1);
  expect(await publishOutbox(db,{add:async()=>({})})).toBe(1);
  expect((await db.query('SELECT * FROM outbox WHERE published_at IS NULL')).rows).toHaveLength(0);
 });
 it('uses the outbox UUID for refund notifications instead of the payment event ID',async()=>{
  const p=await product();const {order:o}=await order(p.id);await pay(o.id,1,'provider-event-not-a-uuid');
  await publishOutbox(db,{add:async(topic,data)=>deliverNotification(db,topic,data)});
  expect((await db.query('SELECT * FROM notifications')).rows).toHaveLength(2);
 });
 it('does not duplicate a notification after job redelivery',async()=>{
  const p=await product();const {order:o}=await order(p.id);const event=(await db.query('SELECT * FROM outbox')).rows[0];
  const data={eventId:event.id,userId:customer.id,orderId:o.id};
  await deliverNotification(db,event.topic,data);await deliverNotification(db,event.topic,data);
  expect((await db.query('SELECT * FROM notifications')).rows).toHaveLength(1);
 });
});
describe('HTTP authorization and validation',()=>{
 it('requires authentication and rejects role escalation during registration',async()=>{
  expect((await request(app).get('/api/products')).status).toBe(401);
  const response=await request(app).post('/api/auth/register').send({email:'new@test.local',name:'New',password:'new-password-123',role:'owner'});
  expect(response.status).toBe(400);
 });
 it('registers a customer, logs in, and invalidates logout sessions',async()=>{
  const body={email:'new@test.local',name:'New',password:'new-password-123'};
  expect((await request(app).post('/api/auth/register').send(body)).body.role).toBe('customer');
  const login=await request(app).post('/api/auth/login').send(body);expect(login.status).toBe(200);
  const header={Authorization:'Bearer '+login.body.token};expect((await request(app).get('/api/me').set(header)).status).toBe(200);
  expect((await request(app).post('/api/auth/logout').set(header)).status).toBe(204);
  expect((await request(app).get('/api/me').set(header)).status).toBe(401);
 });
 it('prevents customers from changing stock and hides costs',async()=>{
  const p=await product();expect((await request(app).post(`/api/products/${p.id}/stock`).set(auth()).send({delta:1,reason:'Restock'})).status).toBe(403);
  const response=await request(app).get('/api/products').set(auth());expect(response.body.items[0]).not.toHaveProperty('cost_cents');
 });
 it('prevents reading or cancelling another customer order',async()=>{
  const p=await product();const {order:o}=await order(p.id);
  expect((await request(app).get('/api/orders/'+o.id).set(auth(2))).status).toBe(404);
  expect((await request(app).post('/api/orders/'+o.id+'/cancel').set(auth(2))).status).toBe(404);
 });
 it('validates quantities, IDs and required idempotency keys',async()=>{
  const p=await product();
  expect((await request(app).post('/api/orders').set(auth()).send({items:[{productId:p.id,quantity:1}]})).status).toBe(400);
  expect((await request(app).post('/api/orders').set(auth()).set('Idempotency-Key',randomUUID()).send({items:[{productId:p.id,quantity:-1}]})).status).toBe(400);
  expect((await request(app).get('/api/orders/not-a-uuid').set(auth())).status).toBe(400);
 });
 it('accepts signed webhook bodies and rejects forged or stale signatures',async()=>{
  const p=await product();const {order:o}=await order(p.id);
  const body=JSON.stringify({eventId:randomUUID(),orderId:o.id,amountCents:15000});
  const post=(timestamp:string,signature:string)=>request(app).post('/api/payments/simulator/webhook').set('Content-Type','application/json').set('x-timestamp',timestamp).set('x-signature',signature).send(body);
  expect((await post(String(Math.floor(Date.now()/1000)),'bad')).status).toBe(401);
  const old='1';expect((await post(old,createHmac('sha256',secret).update(old+'.'+body).digest('hex'))).status).toBe(401);
  const now=String(Math.floor(Date.now()/1000));expect((await post(now,createHmac('sha256',secret).update(now+'.'+body).digest('hex'))).body.outcome).toBe('applied');
 });
 it('uses immutable order costs for gross profit',async()=>{
  const p=await product();const {order:o}=await order(p.id,2);await pay(o.id,30000);await db.query('UPDATE products SET cost_cents=1 WHERE id=$1',[p.id]);
  const response=await request(app).get('/api/dashboard').set(auth(0));expect(response.body.gross_profit_cents).toBe('12000');expect(response.body.sales_cents).toBe('30000');
 });
});

it.skipIf(!process.env.TEST_REDIS_URL)('delivers an outbox event through real Redis and BullMQ',async()=>{
 const { Queue, Worker }=await import('bullmq');const { Redis }=await import('ioredis');
 const connection=new Redis(process.env.TEST_REDIS_URL!,{maxRetriesPerRequest:null});
 const name='stockflow-test-'+randomUUID();const queue=new Queue(name,{connection});
 const worker=new Worker(name,job=>deliverNotification(db,job.name,job.data),{connection});
 try {
  await worker.waitUntilReady();const p=await product();await order(p.id);await publishOutbox(db,queue);
  let count=0;const deadline=Date.now()+5000;
  while(!count && Date.now()<deadline) { count=(await db.query('SELECT * FROM notifications')).rows.length;if(!count)await new Promise(r=>setTimeout(r,50)); }
  expect(count).toBe(1);
 } finally {await worker.close();await queue.obliterate({force:true});await queue.close();await connection.quit();}
},15_000);
