-- Design offers: a percentage off, between two moments (set in IST by the admin, stored as exact instants),
-- for every paid design or for a chosen list of designs.
CREATE TABLE IF NOT EXISTS design_offers (
  id          BIGSERIAL PRIMARY KEY,
  name        VARCHAR(120) NOT NULL,
  percent     NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent < 100),
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  scope       VARCHAR(10) NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'selected')),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT design_offers_ends_after_start CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS design_offers_window ON design_offers (starts_at, ends_at);

CREATE TABLE IF NOT EXISTS design_offer_items (
  offer_id         BIGINT NOT NULL REFERENCES design_offers(id) ON DELETE CASCADE,
  design_category  VARCHAR(20) NOT NULL,
  design_id        BIGINT NOT NULL,
  PRIMARY KEY (offer_id, design_category, design_id)
);
CREATE INDEX IF NOT EXISTS design_offer_items_design ON design_offer_items (design_category, design_id);
