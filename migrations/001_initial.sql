CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE users (
 id uuid PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL,
 password_hash text NOT NULL, role text NOT NULL DEFAULT 'customer' CHECK(role IN ('owner','staff','customer')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE products (
 id uuid PRIMARY KEY, sku text NOT NULL UNIQUE, name text NOT NULL,
 price_cents integer NOT NULL CHECK(price_cents >= 0), cost_cents integer NOT NULL CHECK(cost_cents >= 0),
 stock integer NOT NULL DEFAULT 0 CHECK(stock >= 0), reserved integer NOT NULL DEFAULT 0 CHECK(reserved >= 0 AND reserved <= stock),
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE orders (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','shipped','completed','cancelled','expired')),
 total_cents integer NOT NULL CHECK(total_cents >= 0), expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_user_created ON orders(user_id, created_at DESC, id);
CREATE INDEX orders_pending_expiry ON orders(expires_at) WHERE status = 'pending';
CREATE TABLE order_items (
 order_id uuid NOT NULL REFERENCES orders(id), product_id uuid NOT NULL REFERENCES products(id),
 quantity integer NOT NULL CHECK(quantity > 0), unit_price_cents integer NOT NULL CHECK(unit_price_cents >= 0),
 unit_cost_cents integer NOT NULL CHECK(unit_cost_cents >= 0), PRIMARY KEY(order_id, product_id)
);
CREATE TABLE stock_movements (
 id uuid PRIMARY KEY, product_id uuid NOT NULL REFERENCES products(id), actor_id uuid REFERENCES users(id),
 order_id uuid REFERENCES orders(id), stock_delta integer NOT NULL, reserved_delta integer NOT NULL,
 reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX movements_product_created ON stock_movements(product_id, created_at DESC);
CREATE TABLE idempotency_keys (
 user_id uuid NOT NULL REFERENCES users(id), key text NOT NULL, request_hash text NOT NULL,
 order_id uuid REFERENCES orders(id), PRIMARY KEY(user_id, key)
);
CREATE TABLE payment_events (
 event_id text PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), amount_cents integer NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('applied','refund_required','ignored')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE outbox (
 id uuid PRIMARY KEY, topic text NOT NULL, payload jsonb NOT NULL,
 published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_unpublished ON outbox(created_at) WHERE published_at IS NULL;
CREATE TABLE notifications (
 event_id uuid PRIMARY KEY REFERENCES outbox(id), user_id uuid NOT NULL REFERENCES users(id),
 message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
