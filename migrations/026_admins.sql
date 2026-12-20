-- Logins for the admin site. The first one (the super admin) is created with `npm run admin:create`, never from a file in git.
CREATE TABLE IF NOT EXISTS admins (
  id            BIGSERIAL PRIMARY KEY,
  email         VARCHAR(200) NOT NULL,
  full_name     VARCHAR(100),
  password_hash TEXT NOT NULL,
  role          VARCHAR(20) NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'super_admin')),
  status        VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS admins_email_lower_uidx ON admins (LOWER(email));
ALTER TABLE admins ENABLE ROW LEVEL SECURITY; -- same second lock as every other table (see 025)
