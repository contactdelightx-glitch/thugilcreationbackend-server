const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const app = require('../src/app');
const pool = require('../src/db');
const offers = require('../src/courseOffers');
const { signToken } = require('../src/auth');

let server; let base; let fake; const saved = {};
before(async () => {
  fake = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => { const b = JSON.parse(raw || '{}'); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: `order_TMPCOFF${Date.now()}${Math.floor(Math.random() * 1000)}`, amount: b.amount, receipt: b.receipt })); });
  });
  await new Promise((r) => fake.listen(0, r));
  Object.assign(saved, { b: process.env.RAZORPAY_API_BASE, s: process.env.RAZORPAY_KEY_SECRET, k: process.env.RAZORPAY_KEY_ID });
  process.env.RAZORPAY_API_BASE = `http://localhost:${fake.address().port}`;
  process.env.RAZORPAY_KEY_SECRET = 'tmp_coff_secret';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_TMPCOFF';
  server = app.listen(0); base = `http://localhost:${server.address().port}`;
});
after(async () => {
  for (const [k, v] of [['RAZORPAY_API_BASE', saved.b], ['RAZORPAY_KEY_SECRET', saved.s], ['RAZORPAY_KEY_ID', saved.k]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  server.close(); fake.close(); await pool.end();
});

const json = { 'Content-Type': 'application/json' };
const admin = (path, method = 'GET', body) => fetch(`${base}${path}`, { method, headers: json, body: body ? JSON.stringify(body) : undefined });
const ist = (hours) => `${new Date(Date.now() + hours * 3600e3 + 5.5 * 3600e3).toISOString().slice(0, 19)}+05:30`;
const OFFER = (extra = {}) => ({ name: 'TMP COFFER', percent: 25, starts_at: ist(-1), ends_at: ist(1), scope: 'all', ...extra });
const detail = async (id) => (await (await fetch(`${base}/api/store/courses/${id}`)).json());

test('course offers: set in the admin, shown on the course, charged at checkout and recorded on the enrolment', async () => {
  const offerIds = []; let userId;
  const make = async (body) => { const r = await admin('/api/course-offers', 'POST', body); const j = await r.json(); if (r.status === 201) offerIds.push(j.id); return { r, j }; };
  try {
    const course = (await pool.query('SELECT id, price::float AS price, certificate_with_price::float AS cert FROM courses WHERE is_published AND price >= 100 ORDER BY id LIMIT 1')).rows[0];
    assert.ok(course, 'needs a published course');
    for (const bad of [{ name: '' }, { percent: 0 }, { percent: 100 }, { starts_at: '2030-01-01' }, { ends_at: ist(-5) }, { scope: 'selected' }, { scope: 'selected', items: [999999999] }]) {
      assert.strictEqual((await admin('/api/course-offers', 'POST', OFFER(bad))).status, 400, JSON.stringify(bad));
    }
    let d = await detail(course.id);
    assert.deepStrictEqual([d.course.price, d.course.offer_percent], [course.price, null]);

    const some = await make(OFFER({ scope: 'selected', items: [course.id] }));
    assert.deepStrictEqual([some.j.status, some.j.course_count], ['active', 1]);
    offers.forget();
    d = await detail(course.id);
    assert.strictEqual(d.course.price, Math.round(course.price * 0.75));
    assert.deepStrictEqual([d.course.price_before_offer, d.course.offer_percent], [course.price, 25]);
    for (const p of d.packages) assert.strictEqual(p.price, Math.round(p.price_before_offer * 0.75), p.key);
    const list = (await (await fetch(`${base}/api/store/courses`)).json()).data.find((c) => c.id === String(course.id) || c.id === course.id);
    assert.strictEqual(list.price, Math.round(course.price * 0.75));

    // a bigger offer for all courses wins
    await make(OFFER({ name: 'TMP COFFER big', percent: 60 }));
    d = await detail(course.id);
    assert.strictEqual(d.course.price, Math.round(course.price * 0.4));

    // the checkout charges the offer price and the enrolment records the discount
    userId = (await pool.query("INSERT INTO users (email, password_hash, full_name, phone) VALUES ('tmp-coffer@example.com', 'x', 'Tmp Coffer', '9000000000') RETURNING customer_id")).rows[0].customer_id;
    const auth = { ...json, Authorization: `Bearer ${signToken(userId)}` };
    const basic = d.packages.find((p) => p.name === 'Basic');
    const co = await (await fetch(`${base}/api/store/courses/${course.id}/checkout`, { method: 'POST', headers: auth, body: JSON.stringify({ package: 'basic' }) })).json();
    assert.strictEqual(co.amount, basic.price * 100);
    const payment = 'pay_TMPCOFF1';
    const sig = crypto.createHmac('sha256', 'tmp_coff_secret').update(`${co.orderId}|${payment}`).digest('hex');
    const v = await fetch(`${base}/api/store/courses/checkout/verify`, { method: 'POST', headers: auth, body: JSON.stringify({ razorpay_order_id: co.orderId, razorpay_payment_id: payment, razorpay_signature: sig }) });
    assert.strictEqual(v.status, 200);
    const e = (await pool.query('SELECT base_price::float AS base, discount_percentage::float AS pct, discount_amount::float AS disc, amount_paid::float AS paid FROM enrollments WHERE customer_id = $1', [userId])).rows[0];
    assert.deepStrictEqual([e.base, e.pct, e.disc, e.paid], [course.price, 60, course.price - basic.price, basic.price]);

    // paused / deleted offers give the normal price back
    for (const id of offerIds) assert.strictEqual((await admin(`/api/course-offers/${id}`, 'PATCH', { is_active: false })).status, 200);
    offers.forget();
    assert.strictEqual((await detail(course.id)).course.price, course.price);
    const ids = offerIds.splice(0);
    for (const id of ids) assert.strictEqual((await admin(`/api/course-offers/${id}`, 'DELETE')).status, 204);
    assert.strictEqual((await admin(`/api/course-offers/${ids[0]}`, 'DELETE')).status, 404);
  } finally {
    for (const id of offerIds) await pool.query('DELETE FROM course_offers WHERE id = $1', [id]);
    if (userId) { await pool.query('DELETE FROM enrollments WHERE customer_id = $1', [userId]); await pool.query('DELETE FROM checkout_sessions WHERE customer_id = $1', [userId]); await pool.query('DELETE FROM users WHERE customer_id = $1', [userId]); }
    offers.forget();
  }
});
