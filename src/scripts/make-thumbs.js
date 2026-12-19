/**
 * Makes the small copies (480 and 800 px wide JPEGs) of every design picture and saves them in the bucket under
 * images/_thumbs/. It only ADDS new files there: no existing picture, and nothing in the database, is changed.
 *
 *   node src/scripts/make-thumbs.js                 count what is missing (changes nothing)
 *   node src/scripts/make-thumbs.js --commit        make and save them all
 *   node src/scripts/make-thumbs.js --commit --limit 20     only the first 20 missing (to try it)
 *
 * Safe to run again: pictures that already have their copies are skipped.
 */
require('dotenv').config({ quiet: true });
const pool = require('../db');
const s3 = require('../s3');
const thumbs = require('../thumbs');
const { S3Client, HeadObjectCommand } = require('@aws-sdk/client-s3');

const commit = process.argv.includes('--commit');
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1]) || Infinity;
const TABLES = ['butta_designs', 'pattern_designs', 'full_set_designs', 'brocade_designs', 'pallu_designs', 'border_designs', 'free_image_designs'];
const head = new S3Client({ region: process.env.AWS_REGION, credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY } });
const has = (key) => head.send(new HeadObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: key })).then(() => true, () => false);

async function main() {
  const keys = new Set();
  for (const t of TABLES) {
    const { rows } = await pool.query(`SELECT image_url FROM ${t} WHERE image_url IS NOT NULL`);
    for (const r of rows) for (const u of String(r.image_url).trim().split(/\s+/)) {
      try {
        const url = new URL(u);
        const key = decodeURIComponent(url.pathname.slice(1));
        if (url.hostname === `${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com` && thumbs.thumbKey(key, 480)) keys.add(key);
      } catch { /* not an address */ }
    }
  }
  console.log(`${keys.size} design pictures in the database`);

  const list = [...keys];
  console.log(commit ? 'making the small copies (4 at a time; ones that already exist are skipped)…' : 'dry run: counting what is missing…');
  let ok = 0; let skipped = 0; let bad = 0; let i = 0; let would = 0;
  const started = Date.now();
  async function worker() {
    while (i < list.length && ok + would < limit) {
      const key = list[i++];
      try {
        const missing = [];
        for (const w of thumbs.WIDTHS) if (!(await has(thumbs.thumbKey(key, w)))) missing.push(w);
        if (!missing.length) { skipped += 1; continue; }
        if (!commit) { would += 1; continue; }
        const res = await fetch(`https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${key.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(60000) });
        if (!res.ok) throw new Error(`download ${res.status}`);
        await s3.saveThumbs(key, Buffer.from(await res.arrayBuffer()));
        ok += 1;
      } catch (err) { bad += 1; console.error(`  ${key}: ${err.message}`); }
      if ((i % 100) === 0) console.log(`  ${i}/${list.length}: ${ok} made, ${skipped} already had them, ${bad} failed (${Math.round((Date.now() - started) / 1000)}s)`);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(commit ? `done: ${ok} made, ${skipped} already had them, ${bad} failed, ${Math.round((Date.now() - started) / 1000)}s` : `${would} need their small copies (add --commit to make them)`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
