-- Course offers: a percentage off every package of a course, between two moments (IST in the admin, stored as exact instants),
-- for every published course or for a chosen list of courses.
CREATE TABLE IF NOT EXISTS course_offers (
  id          BIGSERIAL PRIMARY KEY,
  name        VARCHAR(120) NOT NULL,
  percent     NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent < 100),
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  scope       VARCHAR(10) NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'selected')),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT course_offers_ends_after_start CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS course_offers_window ON course_offers (starts_at, ends_at);

CREATE TABLE IF NOT EXISTS course_offer_items (
  offer_id   BIGINT NOT NULL REFERENCES course_offers(id) ON DELETE CASCADE,
  course_id  BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  PRIMARY KEY (offer_id, course_id)
);
CREATE INDEX IF NOT EXISTS course_offer_items_course ON course_offer_items (course_id);
