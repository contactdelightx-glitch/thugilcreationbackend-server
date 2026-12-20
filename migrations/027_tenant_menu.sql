-- Which pages of the tenant admin (a client's own page) each client may open. The super admin changes it per client;
-- the tenant site gets its menu from the backend, and the tenant routes check it again.
ALTER TABLE designers ADD COLUMN IF NOT EXISTS menu JSONB NOT NULL DEFAULT '["dashboard","account","payments","designs"]';
