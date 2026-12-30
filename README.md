# StockFlow

A backend-focused, single-shop inventory and order management application. TypeScript, Express, PostgreSQL, Redis and BullMQ, with a small browser dashboard. Prices use integer minor units (BDT); historical orders retain price and cost snapshots.

**Status: working first release, not a production commerce system.** Payments use a signed simulator, and notifications are in-app. See [verification](docs/VERIFICATION.md) for exactly what was tested and the remaining checks.

## Try it in two commands

Requires Node.js 22 or newer. In the extracted `stockflow` directory:

```bash
npm ci
npm run demo
```

Open http://localhost:3000. Use either:

| Account | Password |
|---|---|
| `owner@stockflow.local` | `local-demo-password` |
| `customer@stockflow.local` | `local-demo-password` |

This entrypoint binds to localhost, uses an ephemeral embedded PostgreSQL database, seeds sample data, and processes notifications in-process. Everything resets when stopped. It does **not** exercise Redis, separate PostgreSQL connections or genuine lock contention. Never deploy the demo entrypoint.

## Run the actual PostgreSQL + Redis architecture

Requires Docker Engine with Compose and Node.js 22+.

```bash
npm ci
cp .env.example .env
```

Edit `.env`: set a random `PAYMENT_WEBHOOK_SECRET` of at least 32 characters, plus `SEED_OWNER_PASSWORD` and `SEED_CUSTOMER_PASSWORD` of at least 12 characters. Generate a secret with:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Start the infrastructure, migrate, and create the initial accounts and products:

```bash
docker compose up -d postgres redis
npm run migrate
npm run seed
npm run dev
```

In a second terminal:

```bash
npm run worker
```

Open http://localhost:3000. Log in with `owner@stockflow.local` or `customer@stockflow.local` and the passwords you set. Rerunning seed will not reset existing passwords or duplicate products. To create other customers, use the registration API. Staff can be provisioned by an operator directly in PostgreSQL; there is no role-management UI yet.

Alternatively, run the API, migration process and worker in containers:

```bash
docker compose up --build -d
```

Then seed using your host terminal (`npm run seed`), or run the seed command inside the API container with your seed environment supplied explicitly. Database and Redis volumes survive restarts. Compose credentials and localhost port bindings are for local development.

## What is implemented

- Registration fixed to customer role; password hashing with salted scrypt.
- Revocable, hashed opaque bearer sessions expiring after eight hours; logout and auth rate limiting.
- Owner/staff permissions and customer order ownership checks, enforced on the server.
- Catalog search and pagination; integer-money validation; customer responses omit cost data.
- Transactional stock adjustments with stock/reserved constraints and movement history.
- Multi-item order reservations with stable product lock order and rollback on any insufficient line.
- Per-user idempotency keys: repeated identical requests return the original order; changed requests conflict.
- Cancellation and background expiry release reservations; payment capture consumes stock once.
- Paid → shipped → completed lifecycle; invalid transitions rejected.
- HMAC-signed simulator payment events with a five-minute signature window and persistent event deduplication.
- Late, incorrect-amount and additional payments go to a manual-review queue. No real refund is performed.
- Transactional outbox, BullMQ retries with exponential backoff, and database-idempotent in-app notifications.
- Sales, gross profit and stock valuation summaries; audit ledger; request IDs and structured logs.
- Docker setup, OpenAPI contract, integration tests and a CI workflow using real PostgreSQL and Redis.

## Dashboard workflows

1. Owner: Inventory → Add product → Adjust stock with a reason.
2. Customer (or owner ordering for their own account): Orders → New order → add product lines → Reserve order.
3. Open order details. Copy the full UUID to use with the simulator script, or cancel the pending order.
4. For payment, run the simulator script below. Refresh the dashboard.
5. Owner: open the paid order and mark it shipped, then completed.
6. Review stock movements and gross-profit figures. Customer notifications appear while the worker runs.

The dashboard is intentionally plain HTML/CSS/JavaScript, with no frontend build step. The backend uses parameterized SQL through `pg` rather than an ORM so locking and transaction boundaries are explicit.

## Payment simulator

The API deliberately has no customer-facing “mark paid” endpoint. Only a correctly signed simulator event can record a payment.

```bash
node scripts/simulate-payment.mjs ORDER_UUID 650000
```

`650000` means BDT 6,500.00. Use the exact order total. To demonstrate deduplication, supply the same event ID on both calls:

```bash
node scripts/simulate-payment.mjs ORDER_UUID 650000 demo-payment-001
node scripts/simulate-payment.mjs ORDER_UUID 650000 demo-payment-001
```

The second call returns `replayed: true`. A distinct event ID represents an additional payment and is flagged for review if already paid. Never use this simulator with real money.

## Tests

```bash
npm run typecheck
npm test
npm run build
```

Without `TEST_DATABASE_URL`, tests run on embedded PostgreSQL (PGlite). For real PostgreSQL lock contention and Redis delivery tests, create a separate disposable database:

```bash
docker compose exec postgres createdb -U stockflow stockflow_test
TEST_DATABASE_URL=postgres://stockflow:stockflow@localhost:5432/stockflow_test TEST_REDIS_URL=redis://localhost:6379 npm test
```

**Tests truncate the test database.** Its name must end in `_test`; never point it at valuable data. The CI workflow runs this native database mode. It is included but was not executed on GitHub during generation.

## Repository map

```text
src/app.ts          HTTP routes, validation, authentication, errors
src/service.ts      Stock, order, payment and expiry transactions
src/db.ts           PostgreSQL pool and transaction helper
src/security.ts     Password, session-token and webhook primitives
src/jobs.ts         Outbox publishing and idempotent notification consumer
src/worker.ts       BullMQ consumer and independent maintenance loops
src/migrate.ts      Tracked SQL migration runner
src/seed.ts         Explicit-password seed accounts and sample products
migrations/         SQL schema, constraints and indexes
public/             Responsive dashboard and OpenAPI specification
scripts/            Local demo and signed payment-event sender
tests/              Integration tests; embedded or real database mode
docs/               Design, API notes and verification limits
```

## Next release / known scope limits

Real payment-provider integration and refunds, email delivery, password recovery/verification, refresh-token rotation, product variants, product editing, returns, purchase lots, date-filtered analytics, multi-shop tenancy, warehouses, distributed rate limiting and performance benchmarks are not implemented. Stock valuation uses the product's fixed unit cost, not FIFO or weighted-average accounting. All sales figures are gross figures before tax, operating expenses and refunds.

See [architecture](docs/ARCHITECTURE.md), [API notes](docs/API.md), and [verification](docs/VERIFICATION.md). The OpenAPI contract is available at `/openapi.json` while the server is running.
