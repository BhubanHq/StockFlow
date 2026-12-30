# API notes

Base URL: `http://localhost:3000/api`. Machine-readable OpenAPI 3.0 contract: `public/openapi.json` (served at `/openapi.json`).

Use `Authorization: Bearer <token>` from login. The dashboard and API share an origin, so CORS is intentionally not enabled.

| Method | Path | Access / effect |
|---|---|---|
| POST | `/auth/register` | Public; creates customer only |
| POST | `/auth/login` | Public; returns eight-hour bearer session |
| POST | `/auth/logout` | Authenticated; revokes current session |
| GET | `/me` | Authenticated account |
| GET | `/products` | Authenticated; search and pagination |
| POST | `/products` | Staff; create zero-stock product |
| POST | `/products/{id}/stock` | Staff; signed quantity adjustment with reason |
| GET | `/stock-movements` | Staff; paginated ledger |
| POST | `/orders` | Authenticated; reserve stock, Idempotency-Key required |
| GET | `/orders` | Own orders for customers, all orders for staff |
| GET | `/orders/{id}` | Own order or staff |
| POST | `/orders/{id}/cancel` | Own pending order or staff |
| POST | `/orders/{id}/status` | Staff; shipped or completed |
| POST | `/payments/simulator/webhook` | Signed simulator protocol, no bearer session |
| GET | `/payments/review` | Owner; latest 100 refund-required simulator events |
| GET | `/dashboard` | Staff; all-time summary |
| GET | `/notifications` | Own latest 50 notifications |

`GET /health` is process liveness; `GET /ready` checks database connectivity. Readiness does not imply worker/Redis health. List endpoints default to page 1, limit 20 (maximum 100). Offset pagination is intentional for this release and has not been benchmarked at large offsets. Product substring search is not claimed to be index-optimized.

## Login

```http
POST /api/auth/login
Content-Type: application/json

{"email":"owner@stockflow.local","password":"your-seeded-password"}
```

Response contains `token`, `expiresIn`, and `user`. Passwords require 12–128 characters. Registration rejects extra fields such as `role`.

## Create product, receive stock, reserve order

```json
{"sku":"KB-001","name":"Mechanical keyboard","priceCents":650000,"costCents":420000}
```

POST this to `/products`, then POST to `/products/{id}/stock`:

```json
{"delta":10,"reason":"Supplier delivery"}
```

POST `/orders` with `Idempotency-Key: <unique key of 8–128 characters>`:

```json
{"items":[{"productId":"<product UUID>","quantity":2}]}
```

A newly created order returns `201` and `{ "replayed": false, "order": ... }`. Identical retries return `200` and `replayed: true`. Reuse of a key with different items returns `409`. Duplicate product lines are rejected: combine quantities into one line. Quantity is 1–1000 per line; at most 30 lines. Product prices come from the database, never the client.

Cancellation is POST `/orders/{id}/cancel`, with no body required. An already-cancelled order is an idempotent success. Other terminal states return `409`. Fulfilment is POST `/orders/{id}/status` with `{"status":"shipped"}` or `{"status":"completed"}`.

## Webhook

POST raw JSON to `/payments/simulator/webhook`:

```json
{"eventId":"unique-payment-event","orderId":"<order UUID>","amountCents":1300000}
```

Headers: `Content-Type: application/json`, `x-timestamp: <Unix seconds>`, `x-signature: <hex HMAC-SHA256(timestamp + '.' + exact raw body)>`. Use the supplied simulator script to avoid signature mistakes.

Responses contain `replayed` and `outcome` (`applied` or `refund_required`; `ignored` is a reserved persisted internal value). Payment review is informational; no actual payment or refund occurs.

## Errors

```json
{"error":{"code":"INSUFFICIENT_STOCK","message":"Insufficient stock for KB-001","requestId":"<UUID>"}}
```

400: validation / invalid input. 401: missing, expired or invalid credentials/signatures. 403: insufficient role. 404: absent or inaccessible resource. 409: stock, idempotency, uniqueness or transition conflict. 413: oversized body. 429: auth rate limit (middleware response may be text). 503: unconfigured payment simulator. Unexpected failures return a generic 500 and log the request ID server-side.
