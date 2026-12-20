const { Router } = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { signAdminToken, verifyAdminToken, signTenantToken, verifyTenantToken } = require('../auth');
const { loadTenant } = require('../tenantAuth');

const router = Router();

// slow down password guessing: 5 tries per email and address every 15 minutes
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRIES = 5;
const tries = new Map();
const recent = (key) => { const now = Date.now(); const hit = (tries.get(key) || []).filter((t) => now - t < WINDOW_MS); tries.set(key, hit); return hit; };
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // so a wrong email and a wrong password take the same time

/**
 * @openapi
 * /api/admin/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Log in to the admin site
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, required: [email, password], properties: { email: { type: string }, password: { type: string } } }
 *     responses:
 *       200: { description: "{ token, admin }" }
 *       401: { description: Wrong email or password }
 *       429: { description: Too many attempts }
 */
router.post('/api/admin/auth/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Enter your email and password' });
  const key = `${req.ip}|${email}`;
  if (recent(key).length >= MAX_TRIES) return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
  try {
    const { rows } = await pool.query('SELECT id, email, full_name, password_hash, role, status FROM admins WHERE LOWER(email) = $1', [email]);
    const a = rows[0];
    if (a) {
      const ok = await bcrypt.compare(password, a.password_hash);
      if (!ok || a.status !== 'active') { tries.set(key, [...recent(key), Date.now()]); return res.status(401).json({ error: 'Wrong email or password' }); }
      tries.delete(key);
      await pool.query('UPDATE admins SET last_login_at = NOW() WHERE id = $1', [a.id]);
      return res.json({ token: signAdminToken(a.id, a.role), admin: { email: a.email, name: a.full_name, role: a.role } });
    }
    // not an admin: a client (tenant) with a password set by the super admin
    const t = (await pool.query("SELECT id, email, password_hash, status FROM designers WHERE LOWER(email) = $1 AND type = 'tenant'", [email])).rows[0];
    const ok = await bcrypt.compare(password, t && t.password_hash ? t.password_hash : DUMMY_HASH);
    if (!t || !t.password_hash || !ok || t.status !== 'active') { tries.set(key, [...recent(key), Date.now()]); return res.status(401).json({ error: 'Wrong email or password' }); }
    tries.delete(key);
    res.json({ token: signTenantToken(t.id), admin: { email: t.email, name: null, role: 'tenant' } });
  } catch (err) {
    console.error('POST /api/admin/auth/login failed:', err.message);
    res.status(500).json({ error: 'Could not log in. Please try again.' });
  }
});

/**
 * @openapi
 * /api/admin/auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: The logged-in admin (also checks the saved login is still valid)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: "{ admin }" }
 *       401: { description: Not logged in }
 */
router.get('/api/admin/auth/me', async (req, res) => {
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  try {
    const t = verifyAdminToken(bearer);
    if (t) {
      const { rows } = await pool.query('SELECT email, full_name, role, status FROM admins WHERE id = $1', [t.id]);
      if (!rows[0] || rows[0].status !== 'active') return res.status(401).json({ error: 'Admin login required' });
      return res.json({ admin: { email: rows[0].email, name: rows[0].full_name, role: rows[0].role } });
    }
    if (verifyTenantToken(bearer)) {
      const tenant = await loadTenant(bearer);
      if (tenant) return res.json({ admin: { email: tenant.email, name: null, role: 'tenant' } });
    }
    res.status(401).json({ error: 'Admin login required' });
  } catch (err) {
    console.error('GET /api/admin/auth/me failed:', err.message);
    res.status(500).json({ error: 'Failed to load your account' });
  }
});

module.exports = router;
