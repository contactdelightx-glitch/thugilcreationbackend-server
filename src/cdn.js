// Pictures live in S3; when a CloudFront address (in front of that bucket) is set, the shop is given it instead, which is much
// faster to load. Nothing changes in the database or in S3.
//   IMAGE_CDN_URL         design pictures   (bucket AWS_BUCKET_NAME, images/ folder)
//   COURSE_IMAGE_CDN_URL  course thumbnails (their bucket's course-thumbnails/ folder)
// A wrong or not-yet-ready address must never break the pictures: a CDN is only used while it answers.
// (Any answer counts, even "forbidden": it means the address exists and CloudFront is reachable.) Checked at most every 60 s.
function watch(envName) {
  const configured = () => (process.env[envName] || '').trim().replace(/\/+$/, '');
  // used from the very first request (the check below runs at start-up and switches it off at once if the address is wrong)
  let up = Boolean(configured()); let checkedAt = 0; let checking = false;
  function check() {
    const base = configured();
    if (!base || checking || Date.now() - checkedAt < 60000) return;
    checking = true;
    fetch(`${base}/`, { method: 'HEAD', signal: AbortSignal.timeout(4000) })
      .then(() => { if (!checkedAt) console.log(`[cdn] ${envName} ${base} is answering: pictures are served from it`); up = true; })
      .catch((err) => { console.error(`[cdn] ${envName} ${base} is not reachable (${err.cause?.code || err.message}): pictures stay on S3`); up = false; })
      .finally(() => { checking = false; checkedAt = Date.now(); });
  }
  setImmediate(check); // first check right at start-up
  return { configured, base: () => { check(); return up ? configured() : ''; } };
}

const images = watch('IMAGE_CDN_URL');
const courses = watch('COURSE_IMAGE_CDN_URL');
const configured = images.configured;
const cdnBase = images.base;
const s3Host = () => `${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com`;

/** the picture's CloudFront address, or the same address when no CDN is set (or it isn't one of our bucket's pictures) */
function cdnUrl(url) {
  const base = cdnBase();
  if (!base || typeof url !== 'string') return url;
  try {
    const u = new URL(url);
    return u.hostname === s3Host() ? `${base}${u.pathname}${u.search}` : url;
  } catch { return url; }
}

/** a design row with its picture addresses on the CDN */
const withCdn = (row) => (cdnBase() ? { ...row, image_url: cdnUrl(row.image_url), images: Array.isArray(row.images) ? row.images.map(cdnUrl) : row.images } : row);

/** a course thumbnail's CloudFront address (the signed S3 link's query is dropped: the CDN serves it without), or null */
function courseThumbUrl(url) {
  const base = courses.base();
  if (!base || typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return /\.s3[.-][a-z0-9-]+\.amazonaws\.com$/i.test(u.hostname) && u.pathname.startsWith('/course-thumbnails/') ? `${base}${u.pathname}` : null;
  } catch { return null; }
}

/** is this one of our pictures, on the bucket or on the CDN? (the bucket's images/ folder only) */
function isOurPicture(raw) {
  try {
    const u = new URL(raw);
    const base = configured();
    const hostOk = u.hostname === s3Host() || (base && u.host === new URL(base).host);
    return u.protocol === 'https:' && Boolean(hostOk) && /^\/images(%2F|\/)[^?#]+$/i.test(u.pathname);
  } catch { return false; }
}

module.exports = { cdnUrl, withCdn, courseThumbUrl, isOurPicture, cdnBase, configured };
