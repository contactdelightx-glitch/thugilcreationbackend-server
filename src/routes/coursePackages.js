const { Router } = require('express');
const pool = require('../db');

const router = Router();
const MAX_PACKAGES = 6;
const MAX_FEATURES = 15;

const COLUMNS = `id, name, tagline, price::float AS price, includes_certificate, includes_doubt_support, is_popular, is_active, position, features`;

function check(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_PACKAGES) return { error: `A course needs 1 to ${MAX_PACKAGES} packages` };
  const out = [];
  for (const [i, b] of list.entries()) {
    const n = `Package ${i + 1}`;
    const name = String(b?.name ?? '').trim().replace(/\s+/g, ' ');
    if (name.length < 1 || name.length > 60) return { error: `${n}: give it a name (up to 60 characters)` };
    const price = Number(b?.price);
    if (b?.price === '' || b?.price == null || !Number.isFinite(price) || price < 0 || price > 10000000) return { error: `${n} (${name}): the price must be a number of 0 or more` };
    const tagline = String(b?.tagline ?? '').trim().slice(0, 160);
    if (tagline.length > 160) return { error: `${n}: the line under the name is too long` };
    if (!Array.isArray(b?.features ?? []) || (b.features || []).length > MAX_FEATURES) return { error: `${n} (${name}): at most ${MAX_FEATURES} checklist points` };
    const features = [];
    for (const f of b.features || []) {
      const text = String(f?.text ?? '').trim();
      const note = String(f?.note ?? '').trim();
      if (!text) continue; // an empty row is simply dropped
      if (text.length > 120 || note.length > 120) return { error: `${n} (${name}): a checklist point is too long (120 characters)` };
      features.push({ text, ...(note ? { note } : {}), included: f?.included !== false });
    }
    const id = b?.id == null || b.id === '' ? null : Number(b.id);
    if (id !== null && (!Number.isInteger(id) || id < 1)) return { error: `${n}: not a valid package` };
    out.push({ id, name, tagline: tagline || null, price: Math.round(price * 100) / 100, includes_certificate: b?.includes_certificate === true, includes_doubt_support: b?.includes_doubt_support === true, is_popular: b?.is_popular === true, is_active: b?.is_active !== false, features });
  }
  if (!out.some((p) => p.is_active)) return { error: 'At least one package must be on for customers' };
  if (out.filter((p) => p.is_popular).length > 1) return { error: 'Only one package can be marked “Most popular”' };
  return { out };
}

/**
 * @openapi
 * /api/courses/{id}/packages:
 *   get:
 *     tags: [Courses]
 *     summary: The packages a course is sold as (all of them, including switched-off ones), in order
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ data: [{ id, name, tagline, price, includes_certificate, includes_doubt_support, is_popular, is_active, features: [{ text, note, included }] }] }" }
 *       404: { description: No such course }
 *   put:
 *     tags: [Courses]
 *     summary: Save the course's packages as a whole list (the order is kept; packages left out are removed). One package means customers go straight to payment
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { packages: { type: array, items: { type: object } } } }
 *     responses:
 *       200: { description: The saved packages }
 *       400: { description: Invalid }
 *       404: { description: No such course }
 */
router.get('/api/courses/:id/packages', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Course not found' });
  try {
    if (!(await pool.query('SELECT 1 FROM courses WHERE id = $1', [id])).rowCount) return res.status(404).json({ error: 'Course not found' });
    res.json({ data: (await pool.query(`SELECT ${COLUMNS} FROM course_packages WHERE course_id = $1 ORDER BY position, id`, [id])).rows });
  } catch (err) {
    console.error('GET /api/courses/:id/packages failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch the packages' });
  }
});

router.put('/api/courses/:id/packages', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Course not found' });
  const { out, error } = check(req.body?.packages);
  if (error) return res.status(400).json({ error });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!(await client.query('SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', [id])).rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Course not found' }); }
    const have = new Set((await client.query('SELECT id FROM course_packages WHERE course_id = $1', [id])).rows.map((r) => String(r.id)));
    const keep = [];
    for (const [i, p] of out.entries()) {
      if (p.id !== null && !have.has(String(p.id))) { await client.query('ROLLBACK'); return res.status(400).json({ error: `Package ${i + 1} does not belong to this course` }); }
      const vals = [p.name, p.tagline, p.price, p.includes_certificate, p.includes_doubt_support, p.is_popular, p.is_active, i + 1, JSON.stringify(p.features)];
      if (p.id !== null) {
        await client.query(`UPDATE course_packages SET name=$1, tagline=$2, price=$3, includes_certificate=$4, includes_doubt_support=$5, is_popular=$6, is_active=$7, position=$8, features=$9, updated_at=NOW() WHERE id=$10 AND course_id=$11`, [...vals, p.id, id]);
        keep.push(String(p.id));
      } else {
        const r = await client.query(`INSERT INTO course_packages (name, tagline, price, includes_certificate, includes_doubt_support, is_popular, is_active, position, features, course_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [...vals, id]);
        keep.push(String(r.rows[0].id));
      }
    }
    await client.query('DELETE FROM course_packages WHERE course_id = $1 AND NOT (id = ANY($2::bigint[]))', [id, keep]);
    await client.query('COMMIT');
    res.json({ data: (await pool.query(`SELECT ${COLUMNS} FROM course_packages WHERE course_id = $1 ORDER BY position, id`, [id])).rows });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /api/courses/:id/packages failed:', err.message);
    res.status(500).json({ error: 'Could not save the packages' });
  } finally {
    client.release();
  }
});

module.exports = router;
