process.env.ADMIN_GATE_TEST = '1'; // this file tests the lock itself, so it must stay on
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');

let app; let pool; let server; let base; let adminId;
const EMAIL = `tmp-admin-${Date.now()}@example.com`;
const PASSWORD = 'tmp-Admin-pass-1!';
const json = { 'Content-Type': 'application/json' };
const login = (email, password) => fetch(`${base}/api/admin/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email, password }) });

before(async () => {
  app = require('../src/app');
  pool = require('../src/db');
  server = app.listen(0);
  base = `http://localhost:${server.address().port}`;
  adminId = (await pool.query("INSERT INTO admins (email, full_name, password_hash, role) VALUES ($1, 'TMP Admin', $2, 'super_admin') RETURNING id", [EMAIL, await bcrypt.hash(PASSWORD, 4)])).rows[0].id;
});

after(async () => {
  await pool.query('DELETE FROM admins WHERE id = $1', [adminId]);
  server.close();
  await pool.end();
});

test('admin routes are locked, the shop stays open', async () => {
  for (const [method, path] of [['GET', '/api/users'], ['GET', '/api/orders'], ['GET', '/api/design-offers'], ['PUT', '/api/courses/1/packages'], ['DELETE', '/api/designers/1'], ['GET', '/api/dashboard'], ['GET', '/api/images']]) {
    const r = await fetch(`${base}${path}`, { method, headers: json, body: method === 'GET' ? undefined : '{}' });
    assert.strictEqual(r.status, 401, `${method} ${path} must need an admin login`);
  }
  assert.strictEqual((await fetch(`${base}/api/store/categories`)).status, 200, 'the shop is open');
  assert.strictEqual((await fetch(`${base}/api/store/offers`)).status, 200);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
  assert.notStrictEqual((await fetch(`${base}/api/razorpay/webhook`, { method: 'POST', body: '{}' })).status, 401, 'Razorpay is not asked for an admin login');
  assert.strictEqual((await fetch(`${base}/api/auth/me`)).status, 401); // shopper login: its own message
});

test('admin login: wrong details are refused, right ones give a token that opens the admin API', async () => {
  assert.strictEqual((await login(EMAIL, 'wrong-password')).status, 401);
  assert.strictEqual((await login('nobody@example.com', PASSWORD)).status, 401);
  assert.strictEqual((await login('', '')).status, 400);
  const ok = await login(EMAIL.toUpperCase(), PASSWORD);
  assert.strictEqual(ok.status, 200);
  const { token, admin } = await ok.json();
  assert.ok(token);
  assert.deepStrictEqual([admin.email, admin.role], [EMAIL, 'super_admin']);
  const H = { Authorization: `Bearer ${token}` };

  assert.strictEqual((await fetch(`${base}/api/users?limit=1`, { headers: H })).status, 200);
  assert.strictEqual((await fetch(`${base}/api/admin/auth/me`, { headers: H })).status, 200);
  assert.strictEqual((await fetch(`${base}/api/users?limit=1&token=${token}`)).status, 200, 'a GET link (picture, download) may carry the token');
  assert.strictEqual((await fetch(`${base}/api/design-offers?token=${token}`, { method: 'POST', headers: json, body: '{}' })).status, 401, 'a token in the address is for GET only');
  assert.strictEqual((await fetch(`${base}/api/users?limit=1`, { headers: { Authorization: `Bearer ${token}x` } })).status, 401, 'a changed token is refused');
});

test('shopper and admin tokens are not interchangeable; a suspended admin is locked out', async () => {
  const { signToken, signAdminToken } = require('../src/auth');
  assert.strictEqual((await fetch(`${base}/api/users?limit=1`, { headers: { Authorization: `Bearer ${signToken(1)}` } })).status, 401, 'a shopper cannot open the admin API');
  assert.strictEqual((await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${signAdminToken(adminId, 'super_admin')}` } })).status, 401, 'an admin token is not a shopper login');

  const good = (await (await login(EMAIL, PASSWORD)).json()).token;
  await pool.query("UPDATE admins SET status = 'suspended' WHERE id = $1", [adminId]);
  assert.strictEqual((await login(EMAIL, PASSWORD)).status, 401, 'a suspended admin cannot log in');
  assert.strictEqual((await fetch(`${base}/api/admin/auth/me`, { headers: { Authorization: `Bearer ${good}` } })).status, 401, 'and an old login stops being accepted by /me');
});
