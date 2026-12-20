// The lock on the tenant routes (/api/tenant/*): a logged-in client (designer of type "tenant", active) and, for a page,
// the menu the super admin allowed for that client. The server decides; hiding a button in the website is never the only check.
const pool = require('./db');
const { verifyTenantToken } = require('./auth');

// the pages a tenant can be given (the key is what the backend checks; the label is what the menu shows)
const PAGES = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'account', label: 'My Account' },
  { key: 'payments', label: 'Payment History' },
  { key: 'designs', label: 'My Designs' },
];
const KEYS = PAGES.map((p) => p.key);

async function loadTenant(token) {
  const id = verifyTenantToken(token);
  if (!id) return null;
  const { rows } = await pool.query("SELECT id, email, status, menu, created_at FROM designers WHERE id = $1 AND type = 'tenant'", [id]);
  const t = rows[0];
  if (!t || t.status !== 'active') return null;
  return { ...t, menu: (Array.isArray(t.menu) ? t.menu : []).filter((k) => KEYS.includes(k)) };
}

/** Express middleware. `page` = the menu key that has to be allowed for this client (leave out for the menu itself). */
const requireTenant = (page) => async (req, res, next) => {
  try {
    const t = await loadTenant((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!t) return res.status(401).json({ error: 'Please log in to continue' });
    if (page && !t.menu.includes(page)) return res.status(403).json({ error: 'This page is not available for your account' });
    req.tenant = t;
    next();
  } catch (err) {
    console.error('tenant check failed:', err.message);
    res.status(500).json({ error: 'Login is not configured on the server' });
  }
};

module.exports = { requireTenant, loadTenant, PAGES, KEYS };
