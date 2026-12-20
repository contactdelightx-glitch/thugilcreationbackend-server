// Creates (or updates the password of) an admin login. The password is never written in a file:
//   printf '%s' 'the-password' | npm run admin:create -- someone@example.com "Full Name" super_admin
// or set ADMIN_PASSWORD in the environment. Roles: admin | super_admin (default super_admin).
require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const pool = require('../db');

async function readPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  if (process.stdin.isTTY) return '';
  let s = '';
  for await (const c of process.stdin) s += c;
  return s.replace(/\r?\n$/, '');
}

(async () => {
  const [email, name, role = 'super_admin'] = process.argv.slice(2);
  const password = await readPassword();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Give the admin email as the first argument');
  if (!['admin', 'super_admin'].includes(role)) throw new Error('Role must be admin or super_admin');
  if (password.length < 10) throw new Error('The password must be at least 10 characters (send it on stdin or set ADMIN_PASSWORD)');
  const hash = await bcrypt.hash(password, 12);
  const r = await pool.query(
    `INSERT INTO admins (email, full_name, password_hash, role) VALUES ($1, $2, $3, $4)
     ON CONFLICT (LOWER(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, status = 'active',
       full_name = COALESCE(EXCLUDED.full_name, admins.full_name), updated_at = NOW()
     RETURNING id, (xmax = 0) AS created`,
    [email.trim(), name || null, hash, role]
  );
  console.log(`${r.rows[0].created ? 'Created' : 'Updated'} ${role} ${email} (id ${r.rows[0].id})`);
  await pool.end();
})().catch(async (e) => { console.error(e.message); await pool.end().catch(() => {}); process.exit(1); });
