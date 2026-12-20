const { Router } = require('express');
const pool = require('../db');
const { requireTenant, PAGES } = require('../tenantAuth');

const router = Router();

// A tenant sees only what belongs to their own email: their designs, and the sales of those designs. Every query is tied to
// req.tenant.email (taken from the login, never from the request), and every route checks the page is allowed for them.
const KEYS = ['butta', 'brocade', 'border', 'pallu', 'pattern', 'full_set', 'free_image'];
const LABEL = { butta: 'Butta', brocade: 'Brocade', border: 'Border', pallu: 'Pallu', pattern: 'Pattern', full_set: 'Full Set', free_image: 'Free Image' };

// the designs of one email, the same columns from every table (only names from the fixed list reach the SQL)
const OWNED = KEYS.map((k) => `SELECT id, '${k}'::varchar AS category, ${k === 'free_image' ? 'NULL::varchar' : 'name'} AS name,
    split_part(btrim(image_url), ' ', 1) AS image_url, final_price, listing_rate, label, created_at
  FROM ${k}_designs WHERE LOWER(designer_email) = LOWER($1)`).join('\n UNION ALL ');

// every paid order line that is one of those designs
const SALES = `SELECT oi.id, oi.order_id, oi.design_name, oi.design_category AS category, oi.final_price::float AS amount,
    o.created_at AS paid_at, o.created_at AT TIME ZONE 'Asia/Kolkata' AS paid_ist
  FROM order_items oi JOIN orders o ON o.id = oi.order_id
  WHERE o.payment_status = 'captured' AND EXISTS (SELECT 1 FROM owned w WHERE w.category = oi.design_category AND w.id = oi.design_id)`;

/**
 * @openapi
 * /api/tenant/menu:
 *   get:
 *     tags: [Tenant]
 *     summary: The pages of the tenant admin this client may open (set by the super admin). The site builds its menu from this
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: "{ email, items: [{ key, label }] }" }
 *       401: { description: Not logged in }
 */
router.get('/api/tenant/menu', requireTenant(), (req, res) => {
  res.json({ email: req.tenant.email, items: PAGES.filter((p) => req.tenant.menu.includes(p.key)) });
});

/**
 * @openapi
 * /api/tenant/dashboard:
 *   get:
 *     tags: [Tenant]
 *     summary: The client's own numbers - designs, sales, this month and the last 12 months
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: "{ designs: { total, byCategory }, sales: { count, total, thisMonth }, months, recent }" }
 *       403: { description: The Dashboard page is not allowed for this client }
 */
router.get('/api/tenant/dashboard', requireTenant('dashboard'), async (req, res) => {
  const email = req.tenant.email;
  try {
    const owned = `WITH owned AS (${OWNED})`;
    const [cats, sum, months, recent] = await Promise.all([
      pool.query(`${owned} SELECT category, COUNT(*)::int AS n FROM owned GROUP BY category`, [email]),
      pool.query(`${owned}, s AS (${SALES})
        SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::float AS total,
               COALESCE(SUM(amount) FILTER (WHERE date_trunc('month', paid_ist) = date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')), 0)::float AS this_month,
               COUNT(*) FILTER (WHERE date_trunc('month', paid_ist) = date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata'))::int AS this_month_count
          FROM s`, [email]),
      pool.query(`${owned}, s AS (${SALES})
        SELECT to_char(m, 'YYYY-MM') AS month, COALESCE(SUM(s.amount), 0)::float AS total, COUNT(s.amount)::int AS sales
          FROM generate_series(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') - interval '11 months', date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata'), interval '1 month') m
          LEFT JOIN s ON date_trunc('month', s.paid_ist) = m GROUP BY m ORDER BY m`, [email]),
      pool.query(`${owned}, s AS (${SALES}) SELECT id, order_id, design_name, category, amount, paid_at FROM s ORDER BY paid_at DESC, id DESC LIMIT 5`, [email]),
    ]);
    const byCategory = KEYS.map((k) => ({ key: k, label: LABEL[k], count: cats.rows.find((r) => r.category === k)?.n || 0 }));
    const s = sum.rows[0];
    res.json({
      designs: { total: byCategory.reduce((a, c) => a + c.count, 0), byCategory },
      sales: { count: s.count, total: s.total, thisMonth: s.this_month, thisMonthCount: s.this_month_count },
      months: months.rows, recent: recent.rows,
    });
  } catch (err) {
    console.error('GET /api/tenant/dashboard failed:', err.message);
    res.status(500).json({ error: 'Failed to load your dashboard' });
  }
});

/**
 * @openapi
 * /api/tenant/account:
 *   get:
 *     tags: [Tenant]
 *     summary: The client's own account details
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: "{ account: { email, status, joined, pages, designs, sales, lastSale } }" }
 *       403: { description: The My Account page is not allowed for this client }
 */
router.get('/api/tenant/account', requireTenant('account'), async (req, res) => {
  const email = req.tenant.email;
  try {
    const owned = `WITH owned AS (${OWNED})`;
    const [d, s] = await Promise.all([
      pool.query(`${owned} SELECT COUNT(*)::int AS n FROM owned`, [email]),
      pool.query(`${owned}, s AS (${SALES}) SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::float AS total, MAX(paid_at) AS last FROM s`, [email]),
    ]);
    res.json({ account: {
      email, status: req.tenant.status, joined: req.tenant.created_at,
      pages: PAGES.filter((p) => req.tenant.menu.includes(p.key)).map((p) => p.label),
      designs: d.rows[0].n, sales: { count: s.rows[0].count, total: s.rows[0].total }, lastSale: s.rows[0].last,
    } });
  } catch (err) {
    console.error('GET /api/tenant/account failed:', err.message);
    res.status(500).json({ error: 'Failed to load your account' });
  }
});

/**
 * @openapi
 * /api/tenant/payments:
 *   get:
 *     tags: [Tenant]
 *     summary: The paid sales of the client's own designs, newest first (no customer details)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: offset, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer, default: 30, maximum: 100 } }
 *     responses:
 *       200: { description: "{ data: [{ id, order_id, design_name, category, amount, paid_at }], summary: { count, total }, total, hasMore }" }
 *       403: { description: The Payment History page is not allowed for this client }
 */
router.get('/api/tenant/payments', requireTenant('payments'), async (req, res) => {
  const email = req.tenant.email;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  try {
    const owned = `WITH owned AS (${OWNED})`;
    const [sum, rows] = await Promise.all([
      pool.query(`${owned}, s AS (${SALES}) SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::float AS total FROM s`, [email]),
      pool.query(`${owned}, s AS (${SALES}) SELECT id, order_id, design_name, category, amount, paid_at FROM s ORDER BY paid_at DESC, id DESC LIMIT $2 OFFSET $3`, [email, limit, offset]),
    ]);
    const total = sum.rows[0].count;
    res.json({ data: rows.rows, summary: sum.rows[0], offset, limit, total, hasMore: offset + rows.rows.length < total });
  } catch (err) {
    console.error('GET /api/tenant/payments failed:', err.message);
    res.status(500).json({ error: 'Failed to load your payment history' });
  }
});

/**
 * @openapi
 * /api/tenant/designs:
 *   get:
 *     tags: [Tenant]
 *     summary: The client's own designs, newest first (preview picture only, never the original file)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: category, schema: { type: string }, description: "all (default) or a style such as butta" }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: offset, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer, default: 24, maximum: 100 } }
 *     responses:
 *       200: { description: "{ data: [{ id, category, name, image_url, final_price, listing_rate, label }], categories, total, hasMore }" }
 *       403: { description: The My Designs page is not allowed for this client }
 */
router.get('/api/tenant/designs', requireTenant('designs'), async (req, res) => {
  const email = req.tenant.email;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 24, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const category = String(req.query.category || 'all');
  const search = String(req.query.search || '').trim();
  if (category !== 'all' && !KEYS.includes(category)) return res.status(400).json({ error: 'Unknown category' });
  try {
    const owned = `WITH owned AS (${OWNED})`;
    const params = [email];
    const where = [];
    if (category !== 'all') { params.push(category); where.push(`category = $${params.length}`); }
    if (search) { params.push(`%${search}%`); where.push(`name ILIKE $${params.length}`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [total, rows, cats] = await Promise.all([
      pool.query(`${owned} SELECT COUNT(*)::int AS n FROM owned ${clause}`, params),
      pool.query(`${owned} SELECT id, category, name, image_url, final_price::float, listing_rate::float, label FROM owned ${clause}
                   ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]),
      pool.query(`${owned} SELECT category, COUNT(*)::int AS n FROM owned GROUP BY category`, [email]),
    ]);
    const n = total.rows[0].n;
    res.json({
      data: rows.rows, offset, limit, total: n, hasMore: offset + rows.rows.length < n,
      categories: KEYS.map((k) => ({ key: k, label: LABEL[k], count: cats.rows.find((r) => r.category === k)?.n || 0 })),
    });
  } catch (err) {
    console.error('GET /api/tenant/designs failed:', err.message);
    res.status(500).json({ error: 'Failed to load your designs' });
  }
});

module.exports = router;
