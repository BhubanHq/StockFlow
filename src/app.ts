import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Database } from './db.js';
import { ApiError, requireCondition as check } from './errors.js';
import { hash, token, passwordHash, verifyPassword, validSignature } from './security.js';
import { services, staff, orderDetail, type Actor } from './service.js';
const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(10_000_000);
const credentials = z.object({ email: z.email().max(254).transform(x => x.toLowerCase()), password: z.string().min(12).max(128) });
const paging = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
const actor = (res: Response) => res.locals.user as Actor;
export function createApp(db: Database, options: { webhookSecret?: string; reservationMinutes?: number; quiet?: boolean } = {}) {
 const app = express();
 const svc = services(db, options.reservationMinutes);
 app.disable('x-powered-by');
 app.use(helmet());
 app.use((req, res, next) => {
  const requestId = randomUUID(); res.setHeader('X-Request-ID', requestId); res.locals.requestId = requestId;
  const start = Date.now();
  res.on('finish', () => { if (!options.quiet) console.log(JSON.stringify({ requestId, method: req.method, path: req.path, status: res.statusCode, durationMs: Date.now() - start })); });
  next();
 });
 app.get('/health', (_req, res) => res.json({ status: 'ok' }));
 app.get('/ready', async (_req, res) => { await db.query('SELECT 1'); res.json({ status: 'ready' }); });
 app.post('/api/payments/simulator/webhook', express.raw({ type: 'application/json', limit: '32kb' }), async (req, res) => {
  check(options.webhookSecret && options.webhookSecret.length >= 32, 503, 'PAYMENTS_DISABLED', 'Payment simulator not configured');
  check(Buffer.isBuffer(req.body) && validSignature(req.body, req.header('x-timestamp') || '', req.header('x-signature') || '', options.webhookSecret), 401, 'INVALID_SIGNATURE', 'Invalid or expired webhook signature');
  let body; try { body = JSON.parse(req.body.toString()); } catch { throw new ApiError(400, 'INVALID_JSON', 'Invalid JSON'); }
  const event = z.object({ eventId: z.string().min(1).max(128), orderId: uuid, amountCents: z.number().int().min(0).max(2_000_000_000) }).strict().parse(body);
  res.json(await svc.payment(event));
 });
 app.use(express.json({ limit: '64kb' }));
 app.use('/api/auth', rateLimit({ windowMs: 15 * 60_000, limit: 50, standardHeaders: 'draft-8', legacyHeaders: false }));
 app.post('/api/auth/register', async (req, res) => {
  const body = credentials.extend({ name: z.string().trim().min(1).max(100) }).strict().parse(req.body);
  const user = (await db.query("INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,$3,$4,'customer') RETURNING id,email,name,role",
   [randomUUID(), body.email, body.name, await passwordHash(body.password)])).rows[0];
  res.status(201).json(user);
 });
 app.post('/api/auth/login', async (req, res) => {
  const body = credentials.parse(req.body);
  const user = (await db.query('SELECT * FROM users WHERE email=$1', [body.email])).rows[0];
  // Perform equivalent KDF work even for unknown accounts.
  const dummy = '00000000000000000000000000000000:' + '00'.repeat(64);
  const valid = await verifyPassword(body.password, user?.password_hash || dummy);
  check(user && valid, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  const sessionToken = token();
  await db.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')", [hash(sessionToken), user.id]);
  res.json({ token: sessionToken, expiresIn: 28800, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
 });
 app.use('/api', async (req, res, next) => {
  const raw = req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  check(raw, 401, 'UNAUTHORIZED', 'Bearer session required');
  const user = (await db.query('SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()', [hash(raw)])).rows[0];
  check(user, 401, 'UNAUTHORIZED', 'Session expired or invalid');
  res.locals.user = user; res.locals.tokenHash = hash(raw); next();
 });
 app.get('/api/me', (_req, res) => res.json(actor(res)));
 app.post('/api/auth/logout', async (_req, res) => { await db.query('DELETE FROM sessions WHERE token_hash=$1', [res.locals.tokenHash]); res.status(204).end(); });
 app.get('/api/products', async (req, res) => {
  const { page, limit } = paging.parse(req.query);
  const search = z.string().max(100).parse(req.query.search || '');
  const result = await db.query("SELECT * FROM products WHERE active=true AND (name ILIKE $1 OR sku ILIKE $1) ORDER BY created_at DESC,id LIMIT $2 OFFSET $3", [`%${search}%`, limit, (page - 1) * limit]);
  res.json({ page, limit, items: result.rows.map(({ cost_cents, ...p }) => staff(actor(res)) ? { ...p, cost_cents } : p) });
 });
 app.post('/api/products', async (req, res) => {
  const body = z.object({ sku: z.string().trim().min(1).max(64), name: z.string().trim().min(1).max(150), priceCents: cents, costCents: cents }).strict().parse(req.body);
  res.status(201).json(await svc.createProduct(actor(res), body));
 });
 app.post('/api/products/:id/stock', async (req, res) => {
  const body = z.object({ delta: z.number().int().min(-1_000_000).max(1_000_000).refine(x => x !== 0), reason: z.string().trim().min(3).max(300) }).strict().parse(req.body);
  res.json(await svc.adjustStock(actor(res), uuid.parse(req.params.id), body.delta, body.reason));
 });
 app.get('/api/stock-movements', async (req, res) => {
  check(staff(actor(res)), 403, 'FORBIDDEN', 'Staff access required');
  const { page, limit } = paging.parse(req.query);
  res.json({ page, limit, items: (await db.query('SELECT m.*,p.sku,p.name,u.name AS actor_name FROM stock_movements m JOIN products p ON p.id=m.product_id LEFT JOIN users u ON u.id=m.actor_id ORDER BY m.created_at DESC,m.id LIMIT $1 OFFSET $2', [limit, (page - 1) * limit])).rows });
 });
 app.post('/api/orders', async (req, res) => {
  const key = z.string().min(8).max(128).parse(req.header('idempotency-key'));
  const body = z.object({ items: z.array(z.object({ productId: uuid, quantity: z.number().int().min(1).max(1000) }).strict()).min(1).max(30) }).strict().parse(req.body);
  const result = await svc.createOrder(actor(res), key, body.items);
  res.status(result.replayed ? 200 : 201).json(result);
 });
 app.get('/api/orders', async (req, res) => {
  const { page, limit } = paging.parse(req.query);
  const filter = staff(actor(res)) ? null : actor(res).id;
  res.json({ page, limit, items: (await db.query('SELECT o.*,u.name AS customer_name FROM orders o JOIN users u ON u.id=o.user_id WHERE ($1::uuid IS NULL OR o.user_id=$1) ORDER BY o.created_at DESC,o.id LIMIT $2 OFFSET $3', [filter, limit, (page - 1) * limit])).rows });
 });
 app.get('/api/orders/:id', async (req, res) => res.json(await orderDetail(db, uuid.parse(req.params.id), actor(res))));
 app.post('/api/orders/:id/cancel', async (req, res) => res.json(await svc.cancelOrder(actor(res), uuid.parse(req.params.id))));
 app.post('/api/orders/:id/status', async (req, res) => {
  const { status } = z.object({ status: z.enum(['shipped', 'completed']) }).strict().parse(req.body);
  res.json(await svc.transition(actor(res), uuid.parse(req.params.id), status));
 });
 app.get('/api/dashboard', async (_req, res) => {
  check(staff(actor(res)), 403, 'FORBIDDEN', 'Staff access required');
  const inventory = (await db.query('SELECT count(*)::int AS products,coalesce(sum(stock),0)::text AS units,coalesce(sum(reserved),0)::text AS reserved,coalesce(sum(stock::bigint*cost_cents),0)::text AS inventory_value_cents FROM products')).rows[0];
  const sales = (await db.query("SELECT coalesce(sum(total_cents),0)::text AS sales_cents,count(*)::int AS orders FROM orders WHERE status IN ('paid','shipped','completed')")).rows[0];
  const profit = (await db.query("SELECT coalesce(sum(i.quantity::bigint*(i.unit_price_cents-i.unit_cost_cents)),0)::text AS gross_profit_cents FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status IN ('paid','shipped','completed')")).rows[0];
  const refundRequired = (await db.query("SELECT count(*)::int AS count FROM payment_events WHERE outcome='refund_required'")).rows[0].count;
  res.json({ ...inventory, ...sales, ...profit, refund_required: refundRequired });
 });
 app.get('/api/payments/review', async (_req, res) => {
  check(actor(res).role === 'owner', 403, 'FORBIDDEN', 'Owner access required');
  res.json({ items: (await db.query("SELECT * FROM payment_events WHERE outcome='refund_required' ORDER BY created_at DESC LIMIT 100")).rows });
 });
 app.get('/api/notifications', async (_req, res) => res.json({ items: (await db.query('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [actor(res).id])).rows }));
 app.use(express.static('public'));
 app.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Route not found')));
 app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
  let status = 500, code = 'INTERNAL_ERROR', message = 'Unexpected server error';
  if (error instanceof ApiError) ({ status, code, message } = error);
  else if (error instanceof z.ZodError) { status = 400; code = 'VALIDATION_ERROR'; message = error.issues.map(x => `${x.path.join('.')}: ${x.message}`).join('; '); }
  else if (error.code === '23505') { status = 409; code = 'CONFLICT'; message = 'Record already exists'; }
  else if (error.code === '23514' || error.code === '22003') { status = 409; code = 'CONSTRAINT_VIOLATION'; message = 'Value violates a database constraint'; }
  else if (error.type === 'entity.parse.failed') { status = 400; code = 'INVALID_JSON'; message = 'Malformed JSON body'; }
  else if (error.type === 'entity.too.large') { status = 413; code = 'BODY_TOO_LARGE'; message = 'Request body too large'; }
  if (status === 500 && !options.quiet) console.error(JSON.stringify({ requestId: res.locals.requestId, event: 'request_failed', message: error.message }));
  res.status(status).json({ error: { code, message, requestId: res.locals.requestId } });
 });
 return app;
}
