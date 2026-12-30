import { randomUUID } from 'node:crypto';
import { postgres, databaseUrl } from './db.js';
import { passwordHash } from './security.js';
import { services } from './service.js';
const db = postgres(databaseUrl());
try {
 const ownerPass = process.env.SEED_OWNER_PASSWORD || '';
 const customerPass = process.env.SEED_CUSTOMER_PASSWORD || '';
 if (ownerPass.length < 12 || customerPass.length < 12) throw new Error('Set SEED_OWNER_PASSWORD and SEED_CUSTOMER_PASSWORD to at least 12 characters each');
 for (const [email,name,role,password] of [['owner@stockflow.local','Shop owner','owner',ownerPass],['customer@stockflow.local','Demo customer','customer',customerPass]]) {
  await db.query('INSERT INTO users(id,email,name,role,password_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(email) DO NOTHING', [randomUUID(),email,name,role,await passwordHash(password!)]);
 }
 const owner = (await db.query("SELECT id,role FROM users WHERE email='owner@stockflow.local'")).rows[0];
 const svc = services(db);
 for (const [sku,name,price,cost,stock] of [['KB-001','Mechanical keyboard',650000,420000,24],['MS-002','Wireless mouse',180000,110000,40],['HB-003','USB-C hub',320000,215000,12],['SSD-004','Portable SSD 1 TB',1050000,820000,8]]) {
  if ((await db.query('SELECT id FROM products WHERE sku=$1', [sku])).rowCount) continue;
  const p = await svc.createProduct(owner, { sku: String(sku), name: String(name), priceCents: Number(price), costCents: Number(cost) });
  await svc.adjustStock(owner,p.id,Number(stock),'Initial inventory');
 }
 console.log('Seeded owner@stockflow.local and customer@stockflow.local. Existing passwords unchanged.');
} finally { await db.close(); }
