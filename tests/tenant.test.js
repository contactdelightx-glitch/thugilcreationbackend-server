process.env.ADMIN_GATE_TEST = '1'; // the lock itself is under test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');

let app; let pool; let server; let base;
const stamp = Date.now();
const A = { email: `tmp-tenant-a-${stamp}@example.com`, pass: 'tenant-A-pass-1' };
const B = { email: `tmp-tenant-b-${stamp}@example.com`, pass: 'tenant-B-pass-1' };
const ids = {}; let customerId; let orderId; let designId;
const json = { 'Content-Type': 'application/json' };
const login = (email, password) => fetch(`${base}/api/admin/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email, password }) });
const get = (path, token) => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
let tokA; let tokB; let adminTok;

before(async () => {
  app = require('../src/app');
  pool = require('../src/db');
  const { signAdminToken } = require('../src/auth');
  adminTok = signAdminToken(0, 'super_admin');
  server = app.listen(0);
  base = `http://localhost:${server.address().port}`;
  for (const [k, t] of [['a', A], ['b', B]]) {
    ids[k] = (await pool.query("INSERT INTO designers (email, type, status, password_hash) VALUES ($1, 'tenant', 'active', $2) RETURNING id", [t.email, await bcrypt.hash(t.pass, 4)])).rows[0].id;
  }
  // one design that belongs to A, and a paid order line for it
  designId = (await pool.query("INSERT INTO butta_designs (product_id, name, designer_email, cards, hooks, epi, ppi, image_type, image_url, original_image_url, final_price, listing_rate) VALUES ($1, 'TMP TENANT DESIGN', $2, 1, 1, 1, 1, 'BMP', 'https://example.com/p.png', 'https://example.com/o.png', 250, 300) RETURNING id", [`TMP-${stamp}`, A.email])).rows[0].id;
  customerId = (await pool.query("INSERT INTO users (email, password_hash, full_name, phone) VALUES ($1, 'x', 'Tmp Buyer', '9000000001') RETURNING customer_id", [`tmp-buyer-${stamp}@example.com`])).rows[0].customer_id;
  orderId = (await pool.query("INSERT INTO orders (customer_id, mobile_number, items_total, platform_fee, total, payment_status, razorpay_order_id, razorpay_payment_id) VALUES ($1, '1', 250, 0, 250, 'captured', $2, $3) RETURNING id", [customerId, `order_TMPT${stamp}`, `pay_TMPT${stamp}`])).rows[0].id;
  await pool.query("INSERT INTO order_items (order_id, position, design_id, design_category, design_name, image_url, price, final_price) VALUES ($1, 1, $2, 'butta', 'TMP TENANT DESIGN', 'https://example.com/p.png', 300, 250)", [orderId, designId]);
  tokA = (await (await login(A.email, A.pass)).json()).token;
  tokB = (await (await login(B.email, B.pass)).json()).token;
});

after(async () => {
  await pool.query('DELETE FROM orders WHERE id = $1', [orderId]);
  await pool.query('DELETE FROM users WHERE customer_id = $1', [customerId]);
  await pool.query('DELETE FROM butta_designs WHERE id = $1', [designId]);
  await pool.query('DELETE FROM designers WHERE id = ANY($1)', [[ids.a, ids.b]]);
  server.close();
  await pool.end();
});

test('a tenant logs in with their own password and cannot use the admin API (or the reverse)', async () => {
  assert.ok(tokA && tokB, 'both tenants got a token');
  assert.strictEqual((await login(A.email, 'wrong-password')).status, 401);
  assert.strictEqual((await get('/api/users?limit=1', tokA)).status, 401, 'a tenant token does not open the admin API');
  assert.strictEqual((await get('/api/designers', tokA)).status, 401);
  assert.strictEqual((await get('/api/tenant/menu', adminTok)).status, 401, 'an admin token is not a tenant login');
  const { signToken } = require('../src/auth');
  assert.strictEqual((await get('/api/tenant/menu', signToken(1))).status, 401, 'a shopper token is not a tenant login');
  assert.strictEqual((await fetch(`${base}/api/tenant/dashboard`)).status, 401);
  assert.strictEqual((await get('/api/auth/me', tokA)).status, 401, 'a tenant token is not a shopper login');
  const me = await (await get('/api/admin/auth/me', tokA)).json();
  assert.deepStrictEqual([me.admin.email, me.admin.role], [A.email, 'tenant']);
});

test('a tenant sees only their own designs and sales', async () => {
  const a = await (await get('/api/tenant/designs', tokA)).json();
  assert.deepStrictEqual(a.data.map((d) => d.name), ['TMP TENANT DESIGN']);
  assert.ok(!JSON.stringify(a).includes('original'), 'never the original file');
  assert.strictEqual((await (await get('/api/tenant/designs', tokB)).json()).total, 0, 'another tenant sees none of them');

  const pay = await (await get('/api/tenant/payments', tokA)).json();
  assert.deepStrictEqual([pay.total, pay.summary.total, pay.data[0].design_name, pay.data[0].amount], [1, 250, 'TMP TENANT DESIGN', 250]);
  assert.ok(!JSON.stringify(pay).includes('Tmp Buyer') && !JSON.stringify(pay).includes('9000000001'), 'no customer details');
  assert.strictEqual((await (await get('/api/tenant/payments', tokB)).json()).total, 0);

  const dash = await (await get('/api/tenant/dashboard', tokA)).json();
  assert.deepStrictEqual([dash.designs.total, dash.sales.count, dash.sales.total], [1, 1, 250]);
  assert.strictEqual(dash.months.length, 12);
  const acc = await (await get('/api/tenant/account', tokA)).json();
  assert.deepStrictEqual([acc.account.email, acc.account.designs, acc.account.sales.count], [A.email, 1, 1]);
});

test('the super admin chooses the menu; the menu and the routes both follow it', async () => {
  const H = { ...json, Authorization: `Bearer ${adminTok}` };
  const menu = await (await get('/api/tenant/menu', tokA)).json();
  assert.deepStrictEqual(menu.items.map((i) => i.key), ['dashboard', 'account', 'payments', 'designs'], 'everything is on by default');

  assert.strictEqual((await fetch(`${base}/api/designers/${ids.a}/menu`, { method: 'PUT', headers: H, body: JSON.stringify({ items: ['dashboard', 'nonsense'] }) })).status, 400);
  assert.strictEqual((await fetch(`${base}/api/designers/${ids.a}/menu`, { method: 'PUT', headers: { ...json, Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ items: ['designs'] }) })).status, 401, 'a tenant cannot change their own menu');
  const saved = await fetch(`${base}/api/designers/${ids.a}/menu`, { method: 'PUT', headers: H, body: JSON.stringify({ items: ['designs', 'dashboard'] }) });
  assert.strictEqual(saved.status, 200);

  assert.deepStrictEqual((await (await get('/api/tenant/menu', tokA)).json()).items.map((i) => i.key), ['dashboard', 'designs'], 'the menu comes from the backend');
  assert.strictEqual((await get('/api/tenant/dashboard', tokA)).status, 200);
  assert.strictEqual((await get('/api/tenant/designs', tokA)).status, 200);
  assert.strictEqual((await get('/api/tenant/payments', tokA)).status, 403, 'a page that is switched off is refused by the server too');
  assert.strictEqual((await get('/api/tenant/account', tokA)).status, 403);
  assert.strictEqual((await get('/api/tenant/payments', tokB)).status, 200, 'another tenant is not affected');
});

test('the super admin can set a tenant password; a suspended tenant is locked out', async () => {
  const H = { ...json, Authorization: `Bearer ${adminTok}` };
  assert.strictEqual((await fetch(`${base}/api/designers/${ids.b}/password`, { method: 'PUT', headers: H, body: JSON.stringify({ password: 'short' }) })).status, 400);
  assert.strictEqual((await fetch(`${base}/api/designers/${ids.b}/password`, { method: 'PUT', headers: json, body: JSON.stringify({ password: 'a-new-password-9' }) })).status, 401, 'needs the admin login');
  assert.strictEqual((await fetch(`${base}/api/designers/${ids.b}/password`, { method: 'PUT', headers: H, body: JSON.stringify({ password: 'a-new-password-9' }) })).status, 200);
  assert.strictEqual((await login(B.email, B.pass)).status, 401, 'the old password stops working');
  assert.strictEqual((await login(B.email, 'a-new-password-9')).status, 200);

  await pool.query("UPDATE designers SET status = 'suspended' WHERE id = $1", [ids.b]);
  assert.strictEqual((await login(B.email, 'a-new-password-9')).status, 401, 'a suspended client cannot log in');
  assert.strictEqual((await get('/api/tenant/menu', tokB)).status, 401, 'and an earlier login stops working at once');
});
