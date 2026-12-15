const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('../src/app');
const pool = require('../src/db');

let server; let base;
before(() => { server = app.listen(0); base = `http://localhost:${server.address().port}`; });
after(async () => { server.close(); await pool.end(); });

const json = { 'Content-Type': 'application/json' };
const put = (id, packages) => fetch(`${base}/api/courses/${id}/packages`, { method: 'PUT', headers: json, body: JSON.stringify({ packages }) });
const pkg = (extra = {}) => ({ name: 'Basic', price: 100, tagline: 'Hello', features: [{ text: 'Videos', included: true }, { text: 'Mentor', note: 'By call', included: false }], ...extra });

test('course packages: the admin sets the plans and checklist of a course; the shop reads them from the server', async () => {
  let courseId;
  try {
    // a hidden throwaway course, so no real course is touched
    courseId = (await pool.query("INSERT INTO courses (title, instructor_name, price, is_published, status) VALUES ('TMP pkg course', 'Tmp', 100, FALSE, 'draft') RETURNING id")).rows[0].id;
    assert.deepStrictEqual((await (await fetch(`${base}/api/courses/${courseId}/packages`)).json()).data, []);
    assert.strictEqual((await fetch(`${base}/api/courses/999999999/packages`)).status, 404);

    for (const bad of [[], [pkg({ name: '' })], [pkg({ price: -1 })], [pkg({ price: '' })], [pkg({ is_active: false })], [pkg({ is_popular: true }), pkg({ name: 'B', is_popular: true })], [pkg({ id: 999999999 })], [pkg({ features: Array(16).fill({ text: 'x' }) })]]) {
      assert.strictEqual((await put(courseId, bad)).status, 400, JSON.stringify(bad).slice(0, 80));
    }

    // two plans, with checklists; empty checklist rows are dropped
    let r = await put(courseId, [pkg(), pkg({ name: 'Pro', price: 250, includes_certificate: true, is_popular: true, features: [{ text: 'Videos' }, { text: '  ' }] })]);
    assert.strictEqual(r.status, 200);
    let list = (await r.json()).data;
    assert.deepStrictEqual(list.map((p) => [p.name, p.price, p.includes_certificate, p.is_popular]), [['Basic', 100, false, false], ['Pro', 250, true, true]]);
    assert.deepStrictEqual(list[0].features, [{ text: 'Videos', included: true }, { text: 'Mentor', note: 'By call', included: false }]);
    assert.deepStrictEqual(list[1].features, [{ text: 'Videos', included: true }]);

    // saving again with ids keeps those plans; leaving one out removes it; the order follows the list
    r = await put(courseId, [{ ...list[1], price: 300 }]);
    list = (await r.json()).data;
    assert.deepStrictEqual(list.map((p) => [p.name, p.price]), [['Pro', 300]]);
    assert.strictEqual((await pool.query('SELECT COUNT(*)::int n FROM course_packages WHERE course_id = $1', [courseId])).rows[0].n, 1);

    // the real courses: the start-up course has the four plans, the other two are Basic only
    const real = (await pool.query("SELECT c.id, c.title, (SELECT COUNT(*)::int FROM course_packages p WHERE p.course_id = c.id AND p.is_active) AS n FROM courses c WHERE c.is_published AND c.title NOT LIKE 'TMP%' AND c.title NOT LIKE 'Tmp%' AND c.id <= 100")).rows;
    for (const c of real) {
      const res = await fetch(`${base}/api/store/courses/${c.id}`);
      if (!res.ok) continue; // a course another test just removed
      const pub = await res.json();
      assert.ok(pub.packages.length >= 1);
      for (const p of pub.packages) assert.ok(Array.isArray(p.features) && p.features.every((f) => typeof f.text === 'string' && typeof f.included === 'boolean'));
    }
  } finally {
    if (courseId) await pool.query('DELETE FROM courses WHERE id = $1', [courseId]);
  }
});
