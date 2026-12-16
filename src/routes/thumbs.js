const { Router } = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const router = Router();
const DIR = process.env.THUMB_DIR || path.join(os.tmpdir(), 'thugil-thumbs');
const WIDTHS = [240, 480, 800, 1200];
const MAX_SOURCE = 30 * 1024 * 1024;
let jimp; // loaded on first use: it is only needed when a picture is first resized

// Only pictures from our own bucket (under images/) are resized, so this can't be used to fetch other sites.
function allowed(raw) {
  try {
    const u = new URL(raw);
    const { AWS_BUCKET_NAME, AWS_REGION } = process.env;
    if (u.protocol !== 'https:' || u.hostname !== `${AWS_BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com`) return false;
    return /^\/images(%2F|\/)[^?#]+$/i.test(u.pathname);
  } catch { return false; }
}

const inflight = new Map(); // one resize per picture at a time

async function make(src, width, file) {
  const res = await fetch(src, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`source ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_SOURCE) throw new Error('source too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_SOURCE) throw new Error('source too large');
  jimp ||= require('jimp').Jimp;
  const img = await jimp.read(buf);
  if (img.bitmap.width > width) img.resize({ w: width });
  const out = await img.getBuffer('image/jpeg', { quality: 72 });
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, file);
  return out;
}

/**
 * @openapi
 * /api/store/thumb.jpg:
 *   get:
 *     tags: [Store]
 *     summary: A small, fast JPEG of one of our design pictures (the originals are large BMP files). Made once, then kept
 *     parameters:
 *       - { in: query, name: u, required: true, schema: { type: string }, description: The picture's address (our bucket only) }
 *       - { in: query, name: w, schema: { type: integer, enum: [240, 480, 800, 1200], default: 480 } }
 *     responses:
 *       200: { description: The JPEG, cached for a year }
 *       400: { description: Not one of our pictures }
 *       502: { description: The picture could not be read }
 */
router.get('/api/store/thumb.jpg', async (req, res) => {
  const src = String(req.query.u || '');
  const width = Number(req.query.w) || 480;
  if (!allowed(src) || !WIDTHS.includes(width)) return res.status(400).json({ error: 'Not a picture we can resize' });
  const file = path.join(DIR, `${crypto.createHash('sha1').update(`${width}|${src}`).digest('hex')}.jpg`);
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  try {
    if (fs.existsSync(file)) return res.type('image/jpeg').sendFile(file);
    const key = file;
    if (!inflight.has(key)) inflight.set(key, make(src, width, file).finally(() => inflight.delete(key)));
    res.type('image/jpeg').send(await inflight.get(key));
  } catch (err) {
    console.error('GET /api/store/thumb.jpg failed:', err.message);
    res.removeHeader('Cache-Control');
    res.status(502).json({ error: 'Could not read the picture' });
  }
});

module.exports = router;
