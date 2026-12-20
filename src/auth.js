// Shopper login tokens: a standard HS256 JWT signed with JWT_SECRET (no extra dependency).
const crypto = require('crypto');

const TTL_SECONDS = 7 * 24 * 60 * 60; // a login lasts a week
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) throw new Error('JWT_SECRET is not set (use at least 16 random characters)');
  return s;
}

const sign = (data) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');

function signToken(customerId) {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: String(customerId), exp: Math.floor(Date.now() / 1000) + TTL_SECONDS });
  return `${head}.${body}.${sign(`${head}.${body}`)}`;
}

/** @returns the customer id (string) or null when the token is missing, forged or expired */
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
  const given = Buffer.from(parts[2]);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const { sub, exp } = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (String(sub).includes(':')) return null; // an admin or tenant token is not a shopper login
    return exp > Math.floor(Date.now() / 1000) ? sub : null;
  } catch { return null; }
}

/** Express middleware: sets req.customerId, or answers 401 */
function requireUser(req, res, next) {
  let id;
  try { id = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, '')); }
  catch (err) { console.error(err.message); return res.status(500).json({ error: 'Login is not configured on the server' }); }
  if (!id) return res.status(401).json({ error: 'Please log in to continue' });
  req.customerId = id;
  next();
}

// Admin logins: the same kind of token, but its subject is "admin:<id>" so it can never be used as a shopper login (and the
// other way round). It lasts 12 hours.
const ADMIN_TTL_SECONDS = 12 * 60 * 60;
function signAdminToken(adminId, role) {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: `admin:${adminId}`, role, exp: Math.floor(Date.now() / 1000) + ADMIN_TTL_SECONDS });
  return `${head}.${body}.${sign(`${head}.${body}`)}`;
}

/** @returns { id, role } for a valid, unexpired admin token, otherwise null */
function verifyAdminToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
    const given = Buffer.from(parts[2]);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    const { sub, role, exp } = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (!String(sub).startsWith('admin:') || !(exp > Math.floor(Date.now() / 1000))) return null;
    return { id: String(sub).slice(6), role };
  } catch { return null; }
}

// Tenant logins (a client's own admin page): subject "tenant:<designer id>", 12 hours, never usable as an admin or shopper token.
function signTenantToken(designerId) {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: `tenant:${designerId}`, exp: Math.floor(Date.now() / 1000) + ADMIN_TTL_SECONDS });
  return `${head}.${body}.${sign(`${head}.${body}`)}`;
}

/** @returns the designer id (string) for a valid, unexpired tenant token, otherwise null */
function verifyTenantToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
    const given = Buffer.from(parts[2]);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    const { sub, exp } = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (!String(sub).startsWith('tenant:') || !(exp > Math.floor(Date.now() / 1000))) return null;
    return String(sub).slice(7);
  } catch { return null; }
}

// Password-reset links. The link is signed with the account's current password hash, so it stops working the moment the
// password changes (it can be used once) and after 30 minutes. Nothing is stored in the database.
const RESET_MINUTES = 30;
const resetSig = (payload, passwordHash) => sign(`reset.${payload}.${passwordHash}`);

function resetToken(customerId, passwordHash) {
  const payload = Buffer.from(`${customerId}.${Math.floor(Date.now() / 1000) + RESET_MINUTES * 60}`).toString('base64url');
  return `${payload}.${resetSig(payload, passwordHash)}`;
}

/** @returns the customer id the link was made for (still to be checked against the account), or null */
function resetTokenOwner(token) {
  const [payload] = String(token || '').split('.');
  try {
    const [id, exp] = Buffer.from(payload || '', 'base64url').toString().split('.');
    return id && Number(exp) > Math.floor(Date.now() / 1000) ? id : null;
  } catch { return null; }
}

function resetTokenValid(token, passwordHash) {
  const [payload, given] = String(token || '').split('.');
  if (!payload || !given || !resetTokenOwner(token)) return false;
  const expected = Buffer.from(resetSig(payload, passwordHash));
  const got = Buffer.from(given);
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

module.exports = { signToken, verifyToken, signAdminToken, verifyAdminToken, signTenantToken, verifyTenantToken, requireUser, resetToken, resetTokenOwner, resetTokenValid, RESET_MINUTES };
