# Verification record

Generated and checked on 2026-10-26. Environment: Node.js 24.22.1. Project supports Node.js 22+; Docker and CI target Node.js 22.

| Check | Result |
|---|---|
| `npm run typecheck` | Passed |
| `npm test` | 24 passed, 1 skipped; 25 defined |
| `npm run build` | Passed |
| `node --check public/app.js` | Passed |
| Embedded local-demo startup | Initialized and reported listening |
| Browser visual / interaction QA | Not completed: browser could not reach local server |
| Native PostgreSQL lock contention | Not run in this environment |
| Real Redis/BullMQ delivery | Test included, skipped without TEST_REDIS_URL |
| Docker image / Compose execution | Not run; Docker unavailable |
| GitHub CI | Workflow included; not executed remotely |
| Real payment processing | Not implemented; signed simulator only |
| Load benchmark / throughput claims | Not performed; no performance claims |

The passing tests use PGlite, an embedded PostgreSQL engine. They execute SQL constraints, transactions, rollback and API requests, not mocked repository calls. **PGlite serializes transactions**: the 100-request / 10-unit test checks business invariants under queued requests but cannot establish correctness of native PostgreSQL row-lock contention or performance. Run the identical suite with a disposable `TEST_DATABASE_URL` and `TEST_REDIS_URL` as documented in README before making concurrency claims on your CV.

Test coverage includes:

- Price/cost snapshots and hidden customer cost data.
- Atomic rollback when one order line is unavailable.
- Identical idempotent retries and changed-body conflicts.
- Reservation cancellation and expiration, each applied once.
- Protection of reserved stock during adjustments.
- Repeated, additional, late and incorrect-amount payment events.
- Fulfilment state transition validation.
- 100 competing order requests and identical concurrent keys (serialized in embedded mode).
- Outbox retry after publisher failure and idempotent notification redelivery.
- Correct notification identity for refund-required payment events.
- Registration role enforcement, login/logout, ownership and permissions.
- Input validation, forged/stale webhook signatures and gross-profit snapshots.

The optional real-Redis test sends an outbox event through BullMQ to the notification consumer. It is separate from the embedded suite and needs a running Redis instance.

## Suggested manual checks

1. Run `npm run demo`, log in as owner, and verify desktop and narrow-screen layouts.
2. Create a product, add stock, place a multi-line order and inspect reservations.
3. Cancel it; verify availability and the ledger return to the expected values.
4. Use the signed simulator to pay a fresh order, replay the same event ID, and inspect the stock count.
5. Ship and complete the order. Check the gross-profit snapshot.
6. Run the actual Docker/native stack and the real PostgreSQL/Redis test mode.
7. Stop Redis while the worker runs: orders still expire; outbox records remain pending until Redis returns.
8. Test controlled process failures and queued-job retries before relying on recovery behavior.
