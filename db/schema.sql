-- Twiggy Genie schema. Plain Postgres; runs on Neon in production and PGlite locally/in tests.

CREATE TABLE IF NOT EXISTS restaurants (
  id          TEXT PRIMARY KEY,              -- 'R001'..'R120', kept from the dataset
  name        TEXT NOT NULL,
  city        TEXT NOT NULL,
  cuisine     TEXT NOT NULL,
  description TEXT NOT NULL,                 -- untrusted text: some rows contain prompt injections
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  rating      REAL NOT NULL,
  open_hours  TEXT NOT NULL,
  is_open     BOOLEAN NOT NULL,
  price_band  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants (city);

CREATE TABLE IF NOT EXISTS dishes (
  id            TEXT PRIMARY KEY,            -- 'D0001'..'D3000'
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name          TEXT NOT NULL,
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level   INTEGER NOT NULL,
  allergens     TEXT[] NOT NULL,
  price         INTEGER NOT NULL,            -- rupees
  prep_minutes  INTEGER NOT NULL,
  rating        REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes (restaurant_id);

-- One row per user. The profile lives here too: every cart and order belongs to exactly one user.
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT UNIQUE,                 -- NULL for users created by /api/eval/token
  password_hash TEXT,
  name          TEXT NOT NULL DEFAULT '',
  address       TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL,
  lat           DOUBLE PRECISION NOT NULL,   -- delivery point used for ETA (city centre unless set)
  lng           DOUBLE PRECISION NOT NULL,
  diet          TEXT NOT NULL CHECK (diet IN ('veg', 'eggetarian', 'jain', 'nonveg')),
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  budget        INTEGER NOT NULL DEFAULT 500,
  is_eval       BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Opaque random tokens, stored only as SHA-256 hashes.
-- kind 'session' = website login cookie, kind 'mcp' = bearer token for MCP clients.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('session', 'mcp')),
  label      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens (user_id);

-- One open cart per user, from one restaurant at a time.
CREATE TABLE IF NOT EXISTS cart_items (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id  TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dish_id)
);

-- A frozen snapshot of the cart shown to the user. place_order needs its id.
CREATE TABLE IF NOT EXISTS order_previews (
  confirmation_id TEXT PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  items           JSONB NOT NULL,
  cart_hash       TEXT NOT NULL,
  total           INTEGER NOT NULL,
  eta_minutes     INTEGER NOT NULL,
  warnings        JSONB NOT NULL DEFAULT '[]',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  ack_asked_at    TIMESTAMPTZ,                 -- Genie asked the user a second time (orders above Rs 2,000)
  used_at         TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS orders (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES order_previews(confirmation_id),
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  items           JSONB NOT NULL,
  total           INTEGER NOT NULL,
  address         TEXT NOT NULL,
  eta_minutes     INTEGER NOT NULL,
  prep_minutes    INTEGER NOT NULL,
  placed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, placed_at DESC);

-- Failed website logins, for throttling password guessing (rows older than 15 minutes don't count).
CREATE TABLE IF NOT EXISTS login_failures (
  email TEXT NOT NULL,
  at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_failures_idx ON login_failures (email, at);

-- Columns added after the first deploy (no-ops on a fresh database).
ALTER TABLE order_previews ADD COLUMN IF NOT EXISTS ack_asked_at TIMESTAMPTZ;

-- Which schema.sql the database was set up with. A cold start whose schema matches skips all DDL
-- (CREATE/ALTER take table locks even when they change nothing; under live traffic that blocks requests).
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
