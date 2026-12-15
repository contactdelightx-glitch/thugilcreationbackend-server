-- The packages (plans) a course is sold as. The admin creates them per course, each with its own price and checklist.
-- A course with one package goes straight to payment; with several, the shopper picks one.
CREATE TABLE IF NOT EXISTS course_packages (
  id                    BIGSERIAL PRIMARY KEY,
  course_id             BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  name                  VARCHAR(60) NOT NULL,
  tagline               VARCHAR(160),
  price                 NUMERIC(10,2) NOT NULL CHECK (price >= 0),
  includes_certificate  BOOLEAN NOT NULL DEFAULT FALSE,
  includes_doubt_support BOOLEAN NOT NULL DEFAULT FALSE,
  certificate_fee       NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (certificate_fee >= 0), -- part of the price, for the revenue reports only
  doubt_support_fee     NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (doubt_support_fee >= 0),
  is_popular            BOOLEAN NOT NULL DEFAULT FALSE,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  position              INTEGER NOT NULL DEFAULT 0,
  features              JSONB NOT NULL DEFAULT '[]', -- [{ text, note, included }]
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS course_packages_course ON course_packages (course_id, position);

-- which package an enrolment was bought as
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS package_name VARCHAR(60);
UPDATE enrollments SET package_name = CASE
    WHEN NOT certificate_included THEN 'Basic'
    WHEN NOT doubt_support_included THEN 'Standard'
    WHEN doubt_support_fee >= 3000 THEN 'Elite'
    ELSE 'Pro' END
  WHERE package_name IS NULL AND payment_status = 'completed';

-- START-UP SAREE DESIGNING COURSE ( ENGLISH ): Basic, Standard, Pro, Elite
INSERT INTO course_packages (course_id, name, tagline, price, includes_certificate, includes_doubt_support, certificate_fee, doubt_support_fee, is_popular, position, features)
SELECT c.id, v.name, v.tagline, v.price, v.cert, v.doubt, v.cfee, v.dfee, v.popular, v.pos,
       jsonb_build_array(
         jsonb_build_object('text', 'Full core video lectures', 'included', true),
         jsonb_build_object('text', '6 months access & updates', 'included', true),
         jsonb_build_object('text', 'Verified professional certificate', 'included', v.cert),
         jsonb_build_object('text', 'Priority doubt support', 'note', 'Text support by chat box', 'included', v.doubt),
         jsonb_build_object('text', '1-on-1 live mentorship', 'note', 'Connected by scheduled call', 'included', v.mentor))
  FROM courses c,
       (VALUES
         ('Basic',    'Learn at your own pace',            7999,  false, false, 0,    0,    false, 1, false),
         ('Standard', 'Perfect for verified certification', 8999,  true,  false, 1000, 0,    false, 2, false),
         ('Pro',      'For full instructor doubt support',  9999,  true,  true,  1000, 1000, true,  3, false),
         ('Elite',    'Ultimate 1-on-1 live mentoring',     11999, true,  true,  1000, 3000, false, 4, true)
       ) AS v(name, tagline, price, cert, doubt, cfee, dfee, popular, pos, mentor)
 WHERE c.title ILIKE 'START-UP SAREE DESIGNING COURSE%ENGLISH%'
   AND NOT EXISTS (SELECT 1 FROM course_packages p WHERE p.course_id = c.id);

-- every other course: one Basic package at the course price (so it goes straight to payment)
INSERT INTO course_packages (course_id, name, tagline, price, position, features)
SELECT c.id, 'Basic', 'Learn at your own pace', c.price, 1,
       jsonb_build_array(
         jsonb_build_object('text', 'Full core video lectures', 'included', true),
         jsonb_build_object('text', CASE WHEN c.duration_months = 1 THEN '1 month access & updates' WHEN c.duration_months > 0 THEN c.duration_months || ' months access & updates' ELSE 'Access & updates' END, 'included', true))
  FROM courses c
 WHERE NOT EXISTS (SELECT 1 FROM course_packages p WHERE p.course_id = c.id);
