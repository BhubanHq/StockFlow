# Architecture and design decisions

## Process topology

```mermaid
flowchart TD
  Browser[Dashboard or API client] --> API[Express API]
  API --> PG[(PostgreSQL)]
  Publisher[Outbox publisher] --> PG
  Publisher --> Redis[(Redis / BullMQ)]
  Redis --> Consumer[Notification worker]
  Consumer --> PG
  Expiry[Reservation expiry loop] --> PG
```

API and worker share one codebase. Publisher, consumer and expiry loops live in the worker process. The expiry loop runs independently of publishing so Redis outages do not stop reservation release. No distributed transaction is attempted across PostgreSQL and Redis.

## Stock invariant

`0 <= reserved <= stock`. Available stock is `stock - reserved`.

- Receipt / adjustment: changes `stock` with an audit movement.
- Reservation: increases `reserved`; stock remains on hand.
- Successful payment: decreases both `stock` and `reserved` by the purchased quantity.
- Cancellation / expiry: decreases only `reserved`.

Database check constraints back up service validation. Products are locked in ascending UUID order. The expiry sweep handles one order per transaction to avoid inconsistent product lock ordering across a batch. Order payment, expiry and cancellation lock the order first, serializing competing state transitions.

## Create-order transaction

1. Insert or wait on `(user_id, idempotency_key)` using `ON CONFLICT DO NOTHING`.
2. Lock the key row. Compare a hash of normalized, sorted product lines.
3. Return the referenced order for an identical replay; conflict for a different request.
4. Lock products in stable order. Check active status and available stock.
5. Insert the order and immutable price/cost snapshots.
6. Reserve stock and append stock movements.
7. Link the key to the order, append an outbox event, and commit.

Any failure rolls back all steps, including the key insert. Keys are scoped to users and retained indefinitely in this version. Identical retries return current order state, not a byte-for-byte copy of the original response. Items cannot be edited after creation; cancel and create a new order.

## Order state machine

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> paid: valid payment before expiry
  pending --> cancelled: owner or customer cancels
  pending --> expired: reservation deadline
  paid --> shipped: staff action
  shipped --> completed: staff action
```

A payment with a mismatched amount, a new payment for an already-paid order, or payment for a cancelled/expired order is recorded as `refund_required`. The application does not automatically refund or reacquire stock. This deliberately chooses the refund-review policy for late payments.

## Payment simulator boundary

The webhook validates HMAC-SHA256 over `timestamp + '.' + rawBody`, with a five-minute timestamp window. It compares signatures in constant time. Event IDs are unique in PostgreSQL. Reuse of an event ID with different order/amount data is rejected.

This is a signed simulator protocol, not a provider-compatible payment gateway. A production provider integration must validate provider-specific signatures, event types, currency, payment intent and captured amount, and support reconciliation and refunds. The simulator is disabled if the configured secret is shorter than 32 characters.

## Outbox delivery

Order changes and their outbox records commit together. The publisher enqueues a job before setting `published_at`; if it crashes in between, the event may be enqueued again. Job IDs reduce duplicate enqueueing while Redis retains the job, and the notification table's unique event ID prevents repeat effects even after that retention period. Delivery is at least once, with an idempotent consumer.

Failed jobs receive five attempts with exponential backoff starting at one second. Exhausted failures remain in Redis (bounded to 5,000 records) for operator inspection; automatic business reconciliation and an operator retry UI are not implemented. Redis AOF is enabled locally. A catastrophic Redis data loss after publication can still lose queued jobs: production requires monitoring, backups and a reconciliation/replay procedure. Published outbox rows are retained to support such work.

## Authentication and permissions

Sessions are opaque random tokens, not JWTs. Only SHA-256 token hashes are stored. Sessions expire after eight hours and logout deletes the session. This provides immediate revocation without a refresh-token subsystem. Passwords use salted scrypt. Role is read from the database on every authenticated request.

The dashboard stores the bearer token in sessionStorage and sends it via Authorization. It escapes inserted user content and uses Helmet's CSP. There is no cookie-based authentication, so cross-site form requests cannot implicitly attach the session. For a production browser application, evaluate an HttpOnly cookie design with explicit CSRF protection and a full session lifecycle.

Customer registration is role-fixed. Customers can list active products, create their own orders, inspect/cancel their own pending orders and read their own notifications. Staff and owners manage products, stock and fulfilment. Only owners can view payment-review details. Provision staff using an operator-controlled process; no public elevation endpoint exists.

## Accounting scope

All amounts are integer paisa with a single BDT display currency. Order totals are bounded to 2,000,000,000 minor units. Reports sum using PostgreSQL bigint/numeric and return aggregate money as strings. Gross profit uses captured order cost snapshots. Inventory valuation uses current fixed unit cost × on-hand quantity, including reserved units. It is not inventory-lot accounting.

## Before public deployment

Run the real PostgreSQL/Redis suite and measure load under your actual hardware. Configure HTTPS, a verified reverse-proxy topology and trusted-proxy setting for rate limiting; do not blindly trust forwarded headers. Use separate secret credentials, database backups and restore drills, monitoring of worker health, expired reservations, unpublished outbox age and failed jobs. The provided limiter is per process. Docker Compose is a local-development setup, not a hardened production deployment.
