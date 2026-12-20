/**
 * One-off: copy the clients' existing passwords (bcrypt hashes) from Supabase public.users into the local designers table,
 * so a client can log in to the tenant admin with the password they already have.
 *
 * Supabase is READ-ONLY here (GET only). Hashes are never printed. Only clients (type tenant) whose local password is still
 * empty are filled in; a password already set here is never replaced. The super admin row is left out (it has its own login).
 *
 *   node src/scripts/import-designer-passwords.js            # dry run (nothing written)
 *   node src/scripts/import-designer-passwords.js --commit   # write
 */
require('dotenv').config({ quiet: true });
const pool = require('../db');

const { SUPABASE_URL: URL_, SUPABASE_SERVICE_KEY: KEY } = process.env;
const COMMIT = process.argv.includes('--commit');
const BCRYPT = /^\$2[aby]\$\d\d\$.{53}$/;

(async () => {
  const res = await fetch(`${URL_}/rest/v1/users?select=id,email,password,type&order=id.asc`, { method: 'GET', headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  const source = await res.json();
  if (!Array.isArray(source)) throw new Error(JSON.stringify(source).slice(0, 200));

  const local = (await pool.query("SELECT id, LOWER(email) AS email, password_hash FROM designers WHERE type = 'tenant'")).rows;
  const byEmail = new Map(local.map((d) => [d.email, d]));
  const todo = [];
  const stats = { source: source.length, notTenant: 0, noLocalClient: 0, badHash: 0, alreadySet: 0 };
  for (const s of source) {
    if (s.type !== 'tenant') { stats.notTenant++; continue; }
    const d = byEmail.get(String(s.email || '').trim().toLowerCase());
    if (!d) { stats.noLocalClient++; continue; }
    if (!BCRYPT.test(String(s.password || ''))) { stats.badHash++; continue; }
    if (d.password_hash) { stats.alreadySet++; continue; }
    todo.push({ id: d.id, hash: s.password });
  }
  console.log({ ...stats, toFill: todo.length, mode: COMMIT ? 'COMMIT' : 'DRY RUN (nothing written)' });
  if (!COMMIT || !todo.length) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let n = 0;
    for (const t of todo) n += (await client.query('UPDATE designers SET password_hash = $2, updated_at = NOW() WHERE id = $1 AND password_hash IS NULL', [t.id, t.hash])).rowCount;
    await client.query('COMMIT');
    console.log({ updated: n });
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
})()
  .catch((e) => { console.error('IMPORT FAILED:', e.message); process.exitCode = 1; })
  .finally(() => pool.end());
