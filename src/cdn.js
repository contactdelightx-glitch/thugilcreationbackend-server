// Design pictures live in the S3 bucket; when IMAGE_CDN_URL is set (the CloudFront address in front of that bucket) the
// shop is given the CloudFront address instead, which is much faster to load. Nothing changes in the database or in S3.
const cdnBase = () => (process.env.IMAGE_CDN_URL || '').trim().replace(/\/+$/, '');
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

/** is this one of our pictures, on the bucket or on the CDN? (the bucket's images/ folder only) */
function isOurPicture(raw) {
  try {
    const u = new URL(raw);
    const base = cdnBase();
    const hostOk = u.hostname === s3Host() || (base && u.host === new URL(base).host);
    return u.protocol === 'https:' && Boolean(hostOk) && /^\/images(%2F|\/)[^?#]+$/i.test(u.pathname);
  } catch { return false; }
}

module.exports = { cdnUrl, withCdn, isOurPicture, cdnBase };
