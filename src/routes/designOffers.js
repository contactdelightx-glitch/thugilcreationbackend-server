const { Router } = require('express');
const pool = require('../db');
const offers = require('../offers');

const router = Router();

// category key -> table (free designs never take part in an offer)
const TABLES = { butta: 'butta_designs', pattern: 'pattern_designs', full_set: 'full_set_designs', brocade: 'brocade_designs', pallu: 'pallu_designs', border: 'border_designs' };
const MAX_DESIGNS = 1000;

const STATUS_SQL = `CASE WHEN NOT o.is_active THEN 'off' WHEN NOW() < o.starts_at THEN 'upcoming' WHEN NOW() >= o.ends_at THEN 'ended' ELSE 'active' END`;
const SELECT = `SELECT o.id, o.name, o.percent::float AS percent, o.scope, o.starts_at, o.ends_at, o.is_active, o.created_at, ${STATUS_SQL} AS status,
                       (SELECT COUNT(*)::int FROM design_offer_items i WHERE i.offer_id = o.id) AS design_count
                  FROM design_offers o`;

// the admin works in IST, so the times come in with their +05:30 offset: the exact moment is what is kept
const moment = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

/** checks the fields; `whole` = every field is required (creating) */
function check(b, whole) {
  const out = {};
  if (whole || b.name !== undefined) {
    const name = String(b.name ?? '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 120) return { error: 'Give the offer a name (2 to 120 characters)' };
    out.name = name;
  }
  if (whole || b.percent !== undefined) {
    const p = Number(b.percent);
    if (!Number.isFinite(p) || p <= 0 || p >= 100) return { error: 'The offer percentage must be more than 0 and less than 100' };
    out.percent = Math.round(p * 100) / 100;
  }
  for (const k of ['starts_at', 'ends_at']) {
    if (whole || b[k] !== undefined) {
      const d = moment(b[k]);
      if (!d) return { error: `${k === 'starts_at' ? 'The start' : 'The end'} must be a date and time like 2026-12-25T09:00:00+05:30` };
      out[k] = d;
    }
  }
  if (whole || b.scope !== undefined) {
    if (!['all', 'selected'].includes(b.scope)) return { error: 'Choose whether the offer is for all designs or for selected designs' };
    out.scope = b.scope;
  }
  if (b.is_active !== undefined) {
    if (typeof b.is_active !== 'boolean') return { error: 'is_active must be true or false' };
    out.is_active = b.is_active;
  }
  if (b.items !== undefined) {
    if (!Array.isArray(b.items) || b.items.length > MAX_DESIGNS) return { error: `Choose at most ${MAX_DESIGNS} designs` };
    const seen = new Set();
    out.items = [];
    for (const it of b.items) {
      const category = String(it?.category);
      const id = Number(it?.id);
      if (!TABLES[category] || !Number.isInteger(id) || id < 1) return { error: 'A chosen design is not valid (free designs cannot be in an offer)' };
      if (!seen.has(`${category}:${id}`)) { seen.add(`${category}:${id}`); out.items.push({ category, id }); }
    }
  }
  return { out };
}

/** the chosen designs that really exist, with what the admin needs to recognise them */
async function describeItems(db, items) {
  const by = {};
  for (const it of items) (by[it.category] ||= []).push(it.id);
  const found = [];
  for (const [category, ids] of Object.entries(by)) {
    const { rows } = await db.query(
      `SELECT id, name, product_id, split_part(btrim(image_url), ' ', 1) AS image_url, listing_rate::float AS listing_rate, final_price::float AS final_price
         FROM ${TABLES[category]} WHERE id = ANY($1::bigint[]) ORDER BY id`, [ids]);
    for (const r of rows) found.push({ ...r, category });
  }
  return found;
}

// ---------- the shop: what is running now ----------
/**
 * @openapi
 * /api/store/offers:
 *   get:
 *     tags: [Store]
 *     summary: The design offers running right now (for a banner), best first
 *     responses:
 *       200: { description: "{ data: [{ id, name, percent, scope, ends_at }] }" }
 */
router.get('/api/store/offers', async (req, res) => {
  try {
    const running = await offers.runningOffers();
    res.json({ data: running.map((o) => ({ id: o.id, name: o.name, percent: o.percent, scope: o.scope, ends_at: o.ends_at })).sort((a, b) => b.percent - a.percent) });
  } catch (err) {
    console.error('GET /api/store/offers failed:', err.message);
    res.status(500).json({ error: 'Failed to load offers' });
  }
});

/**
 * @openapi
 * /api/store/prices:
 *   post:
 *     tags: [Store]
 *     summary: Today's price for designs (the cart uses it so its figures match what is charged, offers included)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { items: { type: array, maxItems: 50, items: { type: object, properties: { category: { type: string }, id: { type: integer } } } } } }
 *     responses:
 *       200: { description: "{ data: [{ category, id, final_price, listing_rate, offer_percent, offer_ends_at }] }" }
 *       400: { description: Not a list of designs }
 */
router.post('/api/store/prices', async (req, res) => {
  const list = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!list || list.length > 50) return res.status(400).json({ error: 'Send up to 50 designs' });
  const all = { ...TABLES, free_image: 'free_image_designs' };
  const by = {};
  for (const it of list) {
    const category = String(it?.category);
    const id = Number(it?.id);
    if (!all[category] || !Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'A design is not valid' });
    (by[category] ||= new Set()).add(id);
  }
  try {
    const running = await offers.runningOffers();
    const data = [];
    for (const [category, ids] of Object.entries(by)) {
      const { rows } = await pool.query(`SELECT id, listing_rate::float AS listing_rate, final_price::float AS final_price FROM ${all[category]} WHERE id = ANY($1::bigint[])`, [[...ids]]);
      for (const r of rows) {
        const p = offers.withOffer({ ...r, category }, running);
        data.push({ category, id: r.id, final_price: p.final_price, listing_rate: p.listing_rate, offer_percent: p.offer_percent, offer_ends_at: p.offer_ends_at || null });
      }
    }
    res.json({ data });
  } catch (err) {
    console.error('POST /api/store/prices failed:', err.message);
    res.status(500).json({ error: 'Failed to load prices' });
  }
});

// ---------- the admin ----------
/**
 * @openapi
 * /api/design-offers:
 *   get:
 *     tags: [Design offers]
 *     summary: All design offers, newest first, each with its status (upcoming, active, ended or off) and how many designs it covers
 *     responses:
 *       200: { description: "{ data: [{ id, name, percent, scope, starts_at, ends_at, is_active, status, design_count }] }" }
 *   post:
 *     tags: [Design offers]
 *     summary: Create an offer. Times carry their IST offset (+05:30). Prices change on the shop by themselves between the two moments
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, percent, starts_at, ends_at, scope]
 *             properties:
 *               name: { type: string }
 *               percent: { type: number, description: More than 0 and less than 100 }
 *               starts_at: { type: string, example: "2026-12-25T09:00:00+05:30" }
 *               ends_at: { type: string, example: "2026-12-31T23:59:00+05:30" }
 *               scope: { type: string, enum: [all, selected] }
 *               is_active: { type: boolean }
 *               items: { type: array, items: { type: object, properties: { category: { type: string }, id: { type: integer } } }, description: Needed when scope is selected }
 *     responses:
 *       201: { description: The offer }
 *       400: { description: Invalid }
 */
router.get('/api/design-offers', async (req, res) => {
  try {
    const { rows } = await pool.query(`${SELECT} ORDER BY o.starts_at DESC, o.id DESC LIMIT 500`);
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /api/design-offers failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch offers' });
  }
});

router.post('/api/design-offers', async (req, res) => {
  const { out, error } = check(req.body || {}, true);
  if (error) return res.status(400).json({ error });
  if (out.ends_at <= out.starts_at) return res.status(400).json({ error: 'The end must be after the start' });
  if (out.scope === 'selected' && !(out.items && out.items.length)) return res.status(400).json({ error: 'Choose at least one design, or make the offer for all designs' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const items = out.scope === 'selected' ? await describeItems(client, out.items) : [];
    if (out.scope === 'selected' && items.length !== out.items.length) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'A chosen design no longer exists' }); }
    const id = (await client.query(
      `INSERT INTO design_offers (name, percent, starts_at, ends_at, scope, is_active) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [out.name, out.percent, out.starts_at, out.ends_at, out.scope, out.is_active ?? true])).rows[0].id;
    for (const it of items) await client.query('INSERT INTO design_offer_items (offer_id, design_category, design_id) VALUES ($1, $2, $3)', [id, it.category, it.id]);
    await client.query('COMMIT');
    offers.forget();
    res.status(201).json((await pool.query(`${SELECT} WHERE o.id = $1`, [id])).rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/design-offers failed:', err.message);
    res.status(500).json({ error: 'Could not save the offer' });
  } finally {
    client.release();
  }
});

/**
 * @openapi
 * /api/design-offers/{id}:
 *   get:
 *     tags: [Design offers]
 *     summary: One offer with the designs it covers (name, picture and price of each)
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: The offer with its designs }
 *       404: { description: Not found }
 *   patch:
 *     tags: [Design offers]
 *     summary: Change an offer (any of the fields above; a new items list replaces the old one)
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: The offer }
 *       400: { description: Invalid }
 *       404: { description: Not found }
 *   delete:
 *     tags: [Design offers]
 *     summary: Delete an offer. Prices go back at once
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       204: { description: Deleted }
 *       404: { description: Not found }
 */
router.get('/api/design-offers/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Offer not found' });
  try {
    const offer = (await pool.query(`${SELECT} WHERE o.id = $1`, [id])).rows[0];
    if (!offer) return res.status(404).json({ error: 'Offer not found' });
    const chosen = (await pool.query('SELECT design_category AS category, design_id AS id FROM design_offer_items WHERE offer_id = $1', [id])).rows.map((r) => ({ category: r.category, id: Number(r.id) }));
    res.json({ ...offer, items: await describeItems(pool, chosen) });
  } catch (err) {
    console.error('GET /api/design-offers/:id failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch the offer' });
  }
});

router.patch('/api/design-offers/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Offer not found' });
  const { out, error } = check(req.body || {}, false);
  if (error) return res.status(400).json({ error });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = (await client.query('SELECT starts_at, ends_at, scope FROM design_offers WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!cur) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Offer not found' }); }
    const starts = out.starts_at || cur.starts_at;
    const ends = out.ends_at || cur.ends_at;
    if (ends <= starts) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The end must be after the start' }); }
    const scope = out.scope || cur.scope;
    let items = null;
    if (out.items !== undefined) {
      items = await describeItems(client, out.items);
      if (items.length !== out.items.length) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'A chosen design no longer exists' }); }
    }
    const have = items ? items.length : (await client.query('SELECT COUNT(*)::int AS n FROM design_offer_items WHERE offer_id = $1', [id])).rows[0].n;
    if (scope === 'selected' && have === 0) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Choose at least one design, or make the offer for all designs' }); }

    const sets = [];
    const params = [];
    for (const k of ['name', 'percent', 'starts_at', 'ends_at', 'scope', 'is_active']) if (out[k] !== undefined) { params.push(out[k]); sets.push(`${k} = $${params.length}`); }
    if (!sets.length && !items) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Nothing to change' }); }
    params.push(id);
    await client.query(`UPDATE design_offers SET ${[...sets, 'updated_at = NOW()'].join(', ')} WHERE id = $${params.length}`, params);
    if (items || scope === 'all') {
      await client.query('DELETE FROM design_offer_items WHERE offer_id = $1', [id]); // an offer for all designs keeps no list
      if (scope === 'selected') for (const it of items) await client.query('INSERT INTO design_offer_items (offer_id, design_category, design_id) VALUES ($1, $2, $3)', [id, it.category, it.id]);
    }
    await client.query('COMMIT');
    offers.forget();
    res.json((await pool.query(`${SELECT} WHERE o.id = $1`, [id])).rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PATCH /api/design-offers/:id failed:', err.message);
    res.status(500).json({ error: 'Could not save the offer' });
  } finally {
    client.release();
  }
});

router.delete('/api/design-offers/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Offer not found' });
  try {
    const { rowCount } = await pool.query('DELETE FROM design_offers WHERE id = $1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'Offer not found' });
    offers.forget();
    res.status(204).end();
  } catch (err) {
    console.error('DELETE /api/design-offers/:id failed:', err.message);
    res.status(500).json({ error: 'Could not delete the offer' });
  }
});

module.exports = router;
