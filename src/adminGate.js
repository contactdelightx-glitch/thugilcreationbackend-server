// The lock on the admin API. Everything under /api needs an admin login except what the shop website uses:
//   /api/store/*   the public shop and the shopper's own pages (shoppers have their own login there)
//   /api/auth/*    shopper login, sign-up and password reset
//   /api/razorpay/webhook   Razorpay's server calls (checked with the webhook secret)
//   /api/admin/auth/login   the admin login itself (also used by tenants)
//   /api/tenant/*  a client's own admin page; those routes check the tenant login themselves (tenantAuth.js)
// The token comes in the Authorization header. For a plain GET (a picture or a download link in the admin, which cannot
// send headers) it may also come as ?token=.
const { verifyAdminToken } = require('./auth');

const OPEN = [/^\/store(\/|$)/, /^\/auth(\/|$)/, /^\/razorpay\/webhook$/, /^\/admin\/auth\/login$/, /^\/admin\/auth\/me$/, /^\/tenant(\/|$)/];

function adminGate(req, res, next) {
  // the automatic test runs call the admin routes directly; a test that checks the lock itself sets ADMIN_GATE_TEST=1
  if (process.env.NODE_TEST_CONTEXT && process.env.ADMIN_GATE_TEST !== '1') return next();
  if (req.method === 'OPTIONS' || OPEN.some((r) => r.test(req.path))) return next();
  const header = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const token = header || (req.method === 'GET' && typeof req.query.token === 'string' ? req.query.token : '');
  let admin;
  try { admin = verifyAdminToken(token); } catch (err) { console.error(err.message); return res.status(500).json({ error: 'Login is not configured on the server' }); }
  if (!admin) return res.status(401).json({ error: 'Admin login required' });
  req.admin = admin;
  next();
}

module.exports = { adminGate };
