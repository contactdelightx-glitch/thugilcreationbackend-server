// Checks, against the real Bunny CDN, that signed links work and that unsigned ones are refused. Read-only: it only GETs.
//   node src/scripts/check-bunny-token.js [bunny-video-id]
// With no id it takes one from the course videos. Needs BUNNY_CDN_URL and BUNNY_TOKEN_KEY in .env.
require('dotenv').config({ quiet: true });
const bunny = require('../bunny');
const pool = require('../db');

const REFERER = process.env.BUNNY_CHECK_REFERER || 'https://thugilcreation.com/';
const get = async (url, referer) => {
  try {
    const r = await fetch(url, { headers: referer ? { Referer: referer } : {}, signal: AbortSignal.timeout(15000) });
    return { status: r.status, text: r.status === 200 ? await r.text() : '' };
  } catch (e) { return { status: `error: ${e.message}`, text: '' }; }
};

(async () => {
  if (!process.env.BUNNY_CDN_URL || !process.env.BUNNY_TOKEN_KEY) { console.log('Set BUNNY_CDN_URL and BUNNY_TOKEN_KEY in Backend/.env first.'); process.exit(1); }
  let id = process.argv[2];
  if (!id) id = (await pool.query("SELECT bunny_video_id FROM course_videos WHERE bunny_video_id IS NOT NULL ORDER BY id LIMIT 1")).rows[0]?.bunny_video_id;
  await pool.end();
  if (!id) { console.log('No Bunny video found. Pass a video id.'); process.exit(1); }
  const plain = `${process.env.BUNNY_CDN_URL.replace(/\/+$/, '')}/${id}/playlist.m3u8`;
  console.log(`video ${id}\n`);

  console.log('Should be refused:');
  console.log('  no token, right site   ', (await get(plain, REFERER)).status);
  console.log('  no token, no referer   ', (await get(plain)).status);

  let working;
  for (const method of ['sha256', 'md5', 'hmac']) {
    const url = bunny.signUrl(plain, { method });
    const r = await get(url, REFERER);
    console.log(`\nmethod ${method}: playlist ${r.status}`);
    if (r.status !== 200) continue;
    // the first line that is a link inside the playlist, then one of its pieces: they must work with the same token
    const rel = r.text.split('\n').find((l) => l && !l.startsWith('#'));
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    const inner = rel ? await get(new URL(rel, base).href, REFERER) : { status: 'no link inside' };
    console.log(`  inside the playlist (${rel}) ${inner.status}`);
    const seg = inner.text.split('\n').find((l) => l && !l.startsWith('#'));
    const piece = seg ? await get(new URL(seg, new URL(rel, base).href).href, REFERER) : { status: 'n/a' };
    console.log(`  first video piece (${seg}) ${piece.status}`);
    const thumb = await get(bunny.signUrl(`${process.env.BUNNY_CDN_URL.replace(/\/+$/, '')}/${id}/thumbnail.jpg`, { method }), REFERER);
    console.log(`  thumbnail ${thumb.status}`);
    console.log(`  signed link, no referer ${(await get(url)).status}  (should be refused)`);
    console.log(`  signed link, other site ${(await get(url, 'https://example.com/')).status}  (should be refused)`);
    if (inner.status === 200 && piece.status === 200) { working = method; break; }
  }
  console.log(working ? `\nUse BUNNY_TOKEN_METHOD=${working}` : '\nNo method worked: check the token key and that CDN token authentication is on for this library.');
})();
