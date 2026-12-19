const { Router } = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { signToken, requireUser, resetToken, resetTokenOwner, resetTokenValid, RESET_MINUTES } = require('../auth');
const { sendMail, layout, esc, siteUrl } = require('../mailer');

const router = Router();

// slow down password guessing: 8 tries per email and address every 15 minutes
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRIES = 8;
const tries = new Map();
function tooMany(key) {
  const now = Date.now();
  const hit = (tries.get(key) || []).filter((t) => now - t < WINDOW_MS);
  tries.set(key, hit);
  return hit.length >= MAX_TRIES;
}
const note = (key) => tries.set(key, [...(tries.get(key) || []), Date.now()]);
// compared against when the email is unknown, so a wrong email and a wrong password take the same time
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const publicUser = (u) => ({ customer_id: u.customer_id, full_name: u.full_name, email: u.email, phone: u.phone });

/**
 * @openapi
 * /api/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Log a shopper in with email and password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties: { email: { type: string }, password: { type: string } }
 *     responses:
 *       200: { description: "{ token, user }" }
 *       401: { description: Wrong email or password }
 *       403: { description: Account is not active }
 *       429: { description: Too many attempts }
 */
router.post('/api/auth/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Enter your email and password' });

  const key = `${req.ip}|${email}`;
  if (tooMany(key)) return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });

  try {
    const { rows } = await pool.query(
      'SELECT customer_id, full_name, email, phone, password_hash, status FROM users WHERE LOWER(email) = $1', [email]
    );
    const user = rows[0];
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) { note(key); return res.status(401).json({ error: 'Wrong email or password' }); }
    if (user.status !== 'active') return res.status(403).json({ error: 'This account is not active. Please contact us.' });
    tries.delete(key);
    res.json({ token: signToken(user.customer_id), user: publicUser(user) });
  } catch (err) {
    console.error('POST /api/auth/login failed:', err.message);
    res.status(500).json({ error: 'Could not log in. Please try again.' });
  }
});

/**
 * @openapi
 * /api/auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: The logged-in shopper (also checks the saved login is still valid)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: The shopper }
 *       401: { description: Not logged in }
 */
router.get('/api/auth/me', requireUser, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT customer_id, full_name, email, phone, status FROM users WHERE customer_id = $1', [req.customerId]);
    if (!rows[0] || rows[0].status !== 'active') return res.status(401).json({ error: 'Please log in to continue' });
    res.json({ user: publicUser(rows[0]) });
  } catch (err) {
    console.error('GET /api/auth/me failed:', err.message);
    res.status(500).json({ error: 'Failed to load your account' });
  }
});

/**
 * @openapi
 * /api/auth/forgot:
 *   post:
 *     tags: [Auth]
 *     summary: Email a password-reset link (404 no_account when the email is not registered)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, required: [email], properties: { email: { type: string } } }
 *     responses:
 *       200: { description: Link sent }
 *       404: { description: No account with this email }
 *       429: { description: Too many requests }
 */
const FORGOT_MSG = 'We have sent a link to reset your password. It works for 30 minutes.';
router.post('/api/auth/forgot', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });
  const key = `forgot|${req.ip}|${email}`;
  if (tooMany(key)) return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
  note(key);
  try {
    const { rows } = await pool.query('SELECT customer_id, full_name, email, password_hash, status FROM users WHERE LOWER(email) = $1', [email]);
    const user = rows[0];
    if (user && user.status === 'active') {
      const url = `${siteUrl()}/#Reset/${resetToken(user.customer_id, user.password_hash)}`;
      await sendMail({
        to: [{ email: user.email, name: user.full_name }], tags: ['password-reset'],
        subject: 'Reset your Thugil Creation password',
        html: layout({
          eyebrow: `Hello, ${String(user.full_name || '').split(' ')[0] || 'there'}`, title: ['Reset your', 'password'],
          intro: `We got a request to reset the password of your account. The link works for ${RESET_MINUTES} minutes and only once.`,
          button: { label: 'Choose a new password', url },
          note: `If you did not ask for this, ignore this email, your password stays the same.<br><br>Button not working? Copy this address into your browser:<br>${esc(url)}`,
        }),
      });
    }
    if (!user) return res.status(404).json({ code: 'no_account', error: 'There is no account with this email. Create an account to start using ThugilCreation.' });
    res.json({ message: FORGOT_MSG });
  } catch (err) {
    console.error('POST /api/auth/forgot failed:', err.message);
    res.json({ message: FORGOT_MSG }); // same answer on a failure: it must not reveal anything
  }
});

/**
 * @openapi
 * /api/auth/reset:
 *   post:
 *     tags: [Auth]
 *     summary: Set a new password with the link from the email (and log the shopper in)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, required: [token, password], properties: { token: { type: string }, password: { type: string } } }
 *     responses:
 *       200: { description: "{ token, user }" }
 *       400: { description: Weak password, or the link is wrong, used or expired }
 */
router.post('/api/auth/reset', async (req, res) => {
  const token = String(req.body?.token || '');
  const password = String(req.body?.password || '');
  if (password.length < 8) return res.status(400).json({ error: 'Use at least 8 characters for the password' });
  if (password.length > 200) return res.status(400).json({ error: 'That password is too long' });
  const key = `reset|${req.ip}`;
  if (tooMany(key)) return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
  const bad = () => { note(key); return res.status(400).json({ error: 'This link has expired or was already used. Please ask for a new one.' }); };
  try {
    const id = resetTokenOwner(token);
    if (!id) return bad();
    const { rows } = await pool.query('SELECT customer_id, full_name, email, phone, password_hash, status FROM users WHERE customer_id = $1', [id]);
    const user = rows[0];
    if (!user || user.status !== 'active' || !resetTokenValid(token, user.password_hash)) return bad();
    const hash = await bcrypt.hash(password, 10);
    // only if the password is still the one the link was made for, so two clicks cannot both win
    const done = await pool.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE customer_id = $2 AND password_hash = $3', [hash, id, user.password_hash]);
    if (!done.rowCount) return bad();
    res.json({ token: signToken(user.customer_id), user: publicUser(user) });
  } catch (err) {
    console.error('POST /api/auth/reset failed:', err.message);
    res.status(500).json({ error: 'Could not reset the password. Please try again.' });
  }
});

/**
 * @openapi
 * /api/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Create a shopper account and log in
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, required: [full_name, email, phone, password], properties: { full_name: { type: string }, email: { type: string }, phone: { type: string }, password: { type: string } } }
 *     responses:
 *       201: { description: "{ token, user }" }
 *       400: { description: Something is missing or wrong }
 *       409: { description: This email or phone already has an account }
 *       429: { description: Too many attempts }
 */
router.post('/api/auth/register', async (req, res) => {
  const full_name = String(req.body?.full_name || '').trim().replace(/\s+/g, ' ');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const phone = String(req.body?.phone || '').replace(/[\s-]/g, '').replace(/^\+?91(?=\d{10}$)/, '');
  const password = String(req.body?.password || '');
  if (full_name.length < 2 || full_name.length > 100) return res.status(400).json({ error: 'Enter your name' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return res.status(400).json({ error: 'Enter a valid email address' });
  if (!/^\d{10}$/.test(phone)) return res.status(400).json({ error: 'Enter your 10-digit mobile number' });
  if (password.length < 8) return res.status(400).json({ error: 'Use at least 8 characters for the password' });
  if (password.length > 200) return res.status(400).json({ error: 'That password is too long' });
  const key = `register|${req.ip}`;
  if (tooMany(key)) return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
  note(key);
  try {
    const taken = await pool.query('SELECT 1 FROM users WHERE LOWER(email) = $1 OR phone = $2', [email, phone]);
    if (taken.rowCount) return res.status(409).json({ error: 'This email or mobile number already has an account. Please log in.' });
    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, phone, password_hash, status) VALUES ($1, $2, $3, $4, 'active')
       RETURNING customer_id, full_name, email, phone`,
      [full_name, email, phone, await bcrypt.hash(password, 10)]
    );
    res.status(201).json({ token: signToken(rows[0].customer_id), user: publicUser(rows[0]) });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'This email or mobile number already has an account. Please log in.' });
    console.error('POST /api/auth/register failed:', err.message);
    res.status(500).json({ error: 'Could not create the account. Please try again.' });
  }
});

module.exports = router;
