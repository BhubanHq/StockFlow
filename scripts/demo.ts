/** Local-only demo: embedded PostgreSQL, no Redis. Never deploy this entrypoint. */
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { Database, Queryable, Result } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { passwordHash } from '../src/security.js';
import { services } from '../src/service.js';
import { deliverNotification } from '../src/jobs.js';
const pg = new PGlite();
await pg.waitReady;
const adapt = (q: any): Queryable => ({ async query(sql: string, params?: any[]): Promise<Result> {
 const result = params ? await q.query(sql, params) : (await q.exec(sql)).at(-1);
 return { rows: result?.rows || [], rowCount: result?.affectedRows || result?.rows?.length || 0 };
}});
const db: Database = { ...adapt(pg), transaction: fn => pg.transaction(q=>fn(adapt(q))), close:()=>pg.close() };
await migrate(db);
const ownerId=randomUUID(), customerId=randomUUID();
const password='local-demo-password';
const encoded=await passwordHash(password);
for (const [id,name,email,role] of [[ownerId,'Shop owner','owner@stockflow.local','owner'],[customerId,'Demo customer','customer@stockflow.local','customer']]) {
 await db.query('INSERT INTO users(id,name,email,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,name,email,role,encoded]);
}
const owner={id:ownerId,role:'owner' as const};const customer={id:customerId,role:'customer' as const};const svc=services(db);
const products=[];
for(const [sku,name,price,cost,stock] of [['KB-001','Mechanical keyboard',650000,420000,24],['MS-002','Wireless mouse',180000,110000,40],['HB-003','USB-C hub',320000,215000,12],['SSD-004','Portable SSD 1 TB',1050000,820000,8]]) {
 const p=await svc.createProduct(owner,{sku:String(sku),name:String(name),priceCents:Number(price),costCents:Number(cost)});
 await svc.adjustStock(owner,p.id,Number(stock),'Initial inventory');products.push(p);
}
for(const [i,status] of ['completed','shipped','paid','pending'].entries()) {
 const {order}=await svc.createOrder(customer,randomUUID(),[{productId:products[i].id,quantity:1}]);
 if(status!=='pending') await svc.payment({eventId:randomUUID(),orderId:order.id,amountCents:order.total_cents});
 if(status==='shipped'||status==='completed') await svc.transition(owner,order.id,'shipped');
 if(status==='completed') await svc.transition(owner,order.id,'completed');
}
let busy=false;
const timer=setInterval(async()=>{
 if(busy)return;busy=true;
 try {
  await svc.expireOrders();
  const rows=(await db.query('SELECT * FROM outbox WHERE published_at IS NULL')).rows;
  for(const event of rows) { await deliverNotification(db,event.topic,{...event.payload,eventId:event.id}); await db.query('UPDATE outbox SET published_at=now() WHERE id=$1',[event.id]); }
 } catch(error) { console.error(error); } finally { busy=false; }
},1000);
const app=createApp(db,{webhookSecret:process.env.PAYMENT_WEBHOOK_SECRET});
const server=app.listen(3000,'127.0.0.1',()=>console.log('LOCAL DEMO: http://localhost:3000\nowner@stockflow.local or customer@stockflow.local\nPassword: local-demo-password\nEphemeral embedded database. Background events processed in-process; Redis is not exercised.'));
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>{clearInterval(timer);server.close(()=>void db.close().then(()=>process.exit(0)));});
