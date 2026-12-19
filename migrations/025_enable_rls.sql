-- Row-level security on every table, as a second lock on the data.
-- The backend's own database role owns the tables, so it keeps working exactly as before. Any other role (a read-only
-- report user, a console login, a leaked shared password for another role) can read or change nothing unless a policy is
-- added for it on purpose. There are no such policies today. FORCE is deliberately not used: it would apply the same
-- lock to the backend itself.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
