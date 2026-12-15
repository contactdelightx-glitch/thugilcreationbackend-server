const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const app = require('../src/app');
const pool = require('../src/db');
const offers = require('../src/offers');
const { signToken } = require('../src/auth');

let server; let base; let fake; const saved = {};
before(async () => {
  // a fake Razorpay (orders only), so a checkout can be tried without any real payment
  fake = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => { const b = JSON.parse(raw || '{}'); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: `order_TMPOFF${Date.now()}${Math.floor(Math.random() * 1000)}`, amount: b.amount, receipt: b.receipt })); });
  });
  await new Promise((r) => fake.listen(0, r));
  Object.assign(saved, { b: process.env.RAZORPAY_API_BASE, s: process.env.RAZORPAY_KEY_SECRET, k: process.env.RAZORPAY_KEY_ID });
  process.env.RAZORPAY_API_BASE = `http://localhost:${fake.address().port}`;
  process.env.RAZORPAY_KEY_SECRET = 'tmp_off_secret';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_TMPOFF';
  server = app.listen(0); base = `http://localhost:${server.address().port}`;
});
after(async () => {
  for (const [k, v] of [['RAZORPAY_API_BASE', saved.b], ['RAZORPAY_KEY_SECRET', saved.s], ['RAZORPAY_KEY_ID', saved.k]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  server.close(); fake.close(); await pool.end();
});

const json = { 'Content-Type': 'application/json' };
const admin = (path, method = 'GET', body) => fetch(`${base}${path}`, { method, headers: json, body: body ? JSON.stringify(body) : undefined });
// IST: a moment `hours` from now, written the way the admin form sends it (+05:30)
const ist = (hours) => {
  const d = new Date(Date.now() + hours * 3600e3 + 5.5 * 3600e3); // shift so the UTC fields read as IST
  return `${d.toISOString().slice(0, 19)}+05:30`;
};
const OFFER = (extra = {}) => ({ name: 'TMP OFFER', percent: 20, starts_at: ist(-1), ends_at: ist(1), scope: 'all', ...extra });
// today's shop entry for one design (found by its product id: the shop lists newest first, so a plain list may not reach it)
const entry = async (d) => (await shop(d.product_id, 'butta')).find((x) => x.id === d.id);
const shop = async (id, category) => (await (await fetch(`${base}/api/store/designs?category=${category}&search=${encodeURIComponent(id)}&limit=48`)).json()).data;

test('design offers: the admin sets them, the shop price and the checkout follow, and they end by themselves', async () => {
  const offerIds = []; let userId;
  const make = async (body) => { const r = await admin('/api/design-offers', 'POST', body); const j = await r.json(); if (r.status === 201) offerIds.push(j.id); return { r, j }; };
  try {
    // two paid designs and a free one, to try the offers on
    const [a, b] = (await pool.query("SELECT id, product_id, listing_rate::float AS l, final_price::float AS f FROM butta_designs WHERE final_price >= 100 ORDER BY id LIMIT 2")).rows;
    const free = (await pool.query('SELECT id FROM free_image_designs ORDER BY id LIMIT 1')).rows[0];
    assert.ok(a && b && free, 'needs two paid butta designs and a free design');

    // ---- the rules ----
    for (const bad of [{ name: '' }, { percent: 0 }, { percent: 100 }, { percent: 'x' }, { starts_at: '2030-01-01' }, { scope: 'some' }, { ends_at: ist(-5) }, { scope: 'selected' }, { scope: 'selected', items: [{ category: 'free_image', id: free.id }] }, { scope: 'selected', items: [{ category: 'butta', id: 999999999 }] }]) {
      assert.strictEqual((await admin('/api/design-offers', 'POST', OFFER(bad))).status, 400, JSON.stringify(bad));
    }

    // ---- times are IST: 9:00 IST is 03:30 UTC ----
    const dated = await make(OFFER({ name: 'TMP OFFER dated', starts_at: '2031-01-01T09:00:00+05:30', ends_at: '2031-01-05T23:59:00+05:30', percent: 10 }));
    assert.strictEqual(dated.r.status, 201);
    assert.deepStrictEqual([dated.j.status, new Date(dated.j.starts_at).toISOString(), new Date(dated.j.ends_at).toISOString()], ['upcoming', '2031-01-01T03:30:00.000Z', '2031-01-05T18:29:00.000Z']);

    // nothing is running yet: the price is the normal one
    offers.forget();
    let row = (await shop(a.product_id, 'butta')).find((x) => x.id === a.id);
    assert.deepStrictEqual([row.final_price, row.offer_percent], [a.f, null]);

    // ---- an offer for all designs, running now ----
    const all = await make(OFFER({ name: 'TMP OFFER all', percent: 20 }));
    assert.strictEqual(all.j.status, 'active');
    row = (await shop(a.product_id, 'butta')).find((x) => x.id === a.id);
    assert.strictEqual(row.final_price, Math.round(a.f * 0.8));
    assert.deepStrictEqual([row.offer_percent, row.price_before_offer, row.listing_rate >= a.f], [20, a.f, true]); // the old price stays, to be shown crossed out
    assert.ok(row.offer_ends_at);
    // a free design never has an offer
    const fr = (await shop('', 'free_image')).find((x) => x.id === free.id);
    assert.ok(!fr || (fr.offer_percent === null && Number(fr.final_price) === 0));

    // ---- an offer for chosen designs: the best percentage wins ----
    const some = await make(OFFER({ name: 'TMP OFFER some', percent: 50, scope: 'selected', items: [{ category: 'butta', id: a.id }] }));
    assert.deepStrictEqual([some.j.design_count, some.j.status], [1, 'active']);
    assert.strictEqual((await entry(a)).final_price, Math.round(a.f * 0.5)); // 50% beats 20%
    assert.strictEqual((await entry(b)).final_price, Math.round(b.f * 0.8)); // the others keep the 20% for all
    const detail = await (await admin(`/api/design-offers/${some.j.id}`)).json();
    assert.deepStrictEqual(detail.items.map((i) => [i.category, i.id]), [['butta', a.id]]);

    // ---- the cart asks for today's prices ----
    const prices = (await (await fetch(`${base}/api/store/prices`, { method: 'POST', headers: json, body: JSON.stringify({ items: [{ category: 'butta', id: a.id }, { category: 'butta', id: b.id }, { category: 'free_image', id: free.id }] }) })).json()).data;
    assert.strictEqual(prices.find((p) => p.id === a.id && p.category === 'butta').final_price, Math.round(a.f * 0.5));
    assert.strictEqual(prices.find((p) => p.category === 'free_image').offer_percent, null);
    assert.strictEqual((await fetch(`${base}/api/store/prices`, { method: 'POST', headers: json, body: JSON.stringify({ items: [{ category: 'nope', id: 1 }] }) })).status, 400);
    const running = await (await fetch(`${base}/api/store/offers`)).json();
    assert.deepStrictEqual(running.data.map((o) => o.percent).slice(0, 2), [50, 20]);

    // ---- the checkout charges the offer price (the server works it out, not the browser) ----
    userId = (await pool.query("INSERT INTO users (email, password_hash, full_name, phone) VALUES ('tmp-offer@example.com', 'x', 'Tmp Offer', '9000000000') RETURNING customer_id")).rows[0].customer_id;
    const auth = { ...json, Authorization: `Bearer ${signToken(userId)}` };
    const co = await (await fetch(`${base}/api/store/checkout`, { method: 'POST', headers: auth, body: JSON.stringify({ items: [{ category: 'butta', id: a.id }, { category: 'butta', id: b.id }] }) })).json();
    assert.strictEqual(co.amount, (Math.round(a.f * 0.5) + Math.round(b.f * 0.8)) * 100);
    const kept = (await pool.query('SELECT amount::float AS amount, items FROM checkout_sessions WHERE razorpay_order_id = $1', [co.orderId])).rows[0];
    assert.deepStrictEqual(kept.items.map((i) => i.final_price), [Math.round(a.f * 0.5), Math.round(b.f * 0.8)]);

    // ---- change and switch off: the price goes back at once ----
    const patched = await (await admin(`/api/design-offers/${all.j.id}`, 'PATCH', { percent: 30 })).json();
    assert.strictEqual(patched.percent, 30);
    assert.strictEqual((await entry(b)).final_price, Math.round(b.f * 0.7));
    assert.strictEqual((await admin(`/api/design-offers/${all.j.id}`, 'PATCH', { is_active: false })).status, 200);
    assert.strictEqual((await entry(b)).final_price, b.f);
    assert.strictEqual((await (await admin(`/api/design-offers/${all.j.id}`)).json()).status, 'off');
    assert.strictEqual((await admin(`/api/design-offers/${all.j.id}`, 'PATCH', { starts_at: ist(5), ends_at: ist(2) })).status, 400);
    assert.strictEqual((await admin(`/api/design-offers/${some.j.id}`, 'PATCH', { scope: 'all' })).status, 200); // all designs keeps no list
    assert.strictEqual((await (await admin(`/api/design-offers/${some.j.id}`)).json()).design_count, 0);

    // ---- an offer that has ended does nothing ----
    const old = await pool.query("INSERT INTO design_offers (name, percent, starts_at, ends_at, scope) VALUES ('TMP OFFER old', 90, NOW() - interval '2 days', NOW() - interval '1 day', 'all') RETURNING id");
    offerIds.push(old.rows[0].id); offers.forget();
    assert.strictEqual((await (await admin(`/api/design-offers/${old.rows[0].id}`)).json()).status, 'ended');
    assert.ok((await entry(b)).final_price >= Math.round(b.f * 0.5)); // not 90% off

    // ---- delete ----
    for (const id of offerIds.splice(0)) assert.strictEqual((await admin(`/api/design-offers/${id}`, 'DELETE')).status, 204);
    assert.strictEqual((await admin(`/api/design-offers/${all.j.id}`, 'DELETE')).status, 404);
    assert.strictEqual((await entry(a)).final_price, a.f);
    assert.strictEqual((await pool.query("SELECT COUNT(*)::int n FROM design_offer_items WHERE offer_id = ANY($1)", [[some.j.id]])).rows[0].n, 0);
  } finally {
    await pool.query("DELETE FROM design_offers WHERE name LIKE 'TMP OFFER%'");
    if (userId) { await pool.query('DELETE FROM checkout_sessions WHERE customer_id = $1', [userId]); await pool.query('DELETE FROM users WHERE customer_id = $1', [userId]); }
    offers.forget();
  }
});
