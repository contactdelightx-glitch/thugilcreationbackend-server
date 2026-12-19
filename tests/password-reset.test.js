const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const bcrypt = require('bcryptjs');

// a fake Brevo that keeps the emails
const sent = [];
const brevo = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => { sent.push(JSON.parse(b || '{}')); res.writeHead(201, { 'Content-Type': 'application/json' }); res.end('{"messageId":"x"}'); });
});

let app; let pool; let server; let base; let id;
const EMAIL = `tmp-reset-${Date.now()}@example.com`;
const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const linkToken = () => /#Reset\/([A-Za-z0-9_.-]+)/.exec(sent[sent.length - 1].htmlContent)[1];

before(async () => {
  await new Promise((r) => brevo.listen(0, r));
  Object.assign(process.env, { BREVO_API_BASE: `http://localhost:${brevo.address().port}`, BREVO_API_KEY: 'k', MAIL_FROM_EMAIL: 'shop@example.com', SITE_URL: 'https://shop.example.com' });
  app = require('../src/app');
  pool = require('../src/db');
  server = app.listen(0);
  base = `http://localhost:${server.address().port}`;
  const r = await pool.query('INSERT INTO users (full_name, email, phone, password_hash, status) VALUES ($1,$2,$3,$4,$5) RETURNING customer_id',
    ['TMP Reset', EMAIL, '0000000000', await bcrypt.hash('old-password-1', 4), 'active']);
  id = r.rows[0].customer_id;
});

after(async () => {
  await pool.query('DELETE FROM users WHERE customer_id = $1', [id]);
  server.close();
  brevo.close();
  await pool.end();
});

test('forgot password: an unknown email is told to create an account, and no mail is sent', async () => {
  const n = sent.length;
  const r = await post('/api/auth/forgot', { email: 'nobody-here@example.com' });
  assert.strictEqual(r.status, 404);
  assert.strictEqual((await r.json()).code, 'no_account');
  assert.strictEqual(sent.length, n);
  assert.strictEqual((await post('/api/auth/forgot', { email: 'not an email' })).status, 400);
});

test('forgot, reset, login with the new password, and the link works once only', async () => {
  const r = await post('/api/auth/forgot', { email: EMAIL.toUpperCase() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(sent[sent.length - 1].to[0].email, EMAIL);
  const token = linkToken();

  assert.strictEqual((await post('/api/auth/reset', { token, password: 'short' })).status, 400);
  assert.strictEqual((await post('/api/auth/reset', { token: token + 'x', password: 'brand-new-pass-2' })).status, 400);

  const ok = await post('/api/auth/reset', { token, password: 'brand-new-pass-2' });
  assert.strictEqual(ok.status, 200);
  assert.ok((await ok.json()).token);
  assert.strictEqual((await post('/api/auth/login', { email: EMAIL, password: 'brand-new-pass-2' })).status, 200);
  assert.strictEqual((await post('/api/auth/login', { email: EMAIL, password: 'old-password-1' })).status, 401);
  assert.strictEqual((await post('/api/auth/reset', { token, password: 'another-pass-3' })).status, 400); // used
});

test('register creates an account that can log in; duplicates and bad input are refused', async () => {
  const mail = `tmp-reg-${Date.now()}@example.com`;
  const body = { full_name: 'TMP Register', email: mail, phone: '+91 90000 11122', password: 'long-enough-1' };
  try {
    assert.strictEqual((await post('/api/auth/register', { ...body, password: 'short' })).status, 400);
    assert.strictEqual((await post('/api/auth/register', { ...body, phone: '123' })).status, 400);
    const ok = await post('/api/auth/register', body);
    assert.strictEqual(ok.status, 201);
    const j = await ok.json();
    assert.ok(j.token);
    assert.strictEqual(j.user.phone, '9000011122');
    assert.strictEqual((await post('/api/auth/register', body)).status, 409);
    assert.strictEqual((await post('/api/auth/login', { email: mail, password: 'long-enough-1' })).status, 200);
  } finally {
    await pool.query('DELETE FROM users WHERE email = $1', [mail]);
  }
});
