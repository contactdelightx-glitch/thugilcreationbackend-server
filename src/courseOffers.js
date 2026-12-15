// Course offers: while one is running, every package of the course costs the percentage less. Worked out here only,
// so the course pages and the checkout agree.
const pool = require('./db');

const TTL_MS = 5000;
let cache = { at: 0, offers: null };
const forget = () => { cache = { at: 0, offers: null }; };

async function runningOffers(db = pool) {
  if (cache.offers && Date.now() - cache.at < TTL_MS) return cache.offers;
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.percent::float AS percent, o.scope, o.starts_at, o.ends_at,
            COALESCE(array_agg(i.course_id::text) FILTER (WHERE i.offer_id IS NOT NULL), '{}') AS items
       FROM course_offers o LEFT JOIN course_offer_items i ON i.offer_id = o.id
      WHERE o.is_active AND o.starts_at <= NOW() AND o.ends_at > NOW()
        AND (o.name LIKE 'TMP %') = $1 -- the tests' throwaway offers (named "TMP …") only ever run in tests, and real offers never do
      GROUP BY o.id`, [process.env.OFFERS_TEST === '1']);
  cache = { at: Date.now(), offers: rows.map((o) => ({ ...o, items: new Set(o.items) })) };
  return cache.offers;
}

/** the best (highest %) running offer covering this course, or null */
function offerFor(offers, courseId) {
  let best = null;
  for (const o of offers) {
    if (o.scope === 'selected' && !o.items.has(String(courseId))) continue;
    if (!best || o.percent > best.percent) best = o;
  }
  return best;
}

const discounted = (price, percent) => Math.max(1, Math.round((Number(price) * (100 - percent)) / 100));

/** a price with the offer applied: { price, price_before_offer, offer_percent, offer_name, offer_ends_at } */
function priceWith(price, offer) {
  const base = Number(price);
  if (!offer || !(base > 0)) return { price: base, offer_percent: null };
  const now = discounted(base, offer.percent);
  if (now >= base) return { price: base, offer_percent: null };
  return { price: now, price_before_offer: base, offer_percent: offer.percent, offer_name: offer.name, offer_ends_at: offer.ends_at };
}

/** the course's shown price is its cheapest package; "with certificate" is the cheapest package that includes one */
function fromPackages(row, pkgs) {
  if (!pkgs || !pkgs.length) return row;
  const cert = pkgs.filter((p) => p.includes_certificate).map((p) => Number(p.price));
  return { ...row, price: Math.min(...pkgs.map((p) => Number(p.price))), certificate_with_price: cert.length ? Math.min(...cert) : null };
}

/** a course row with the offer applied to its price and its with-certificate price (the original price is kept as price_before_offer) */
function courseWith(row, offer) {
  const o = priceWith(row.price, offer);
  if (!o.offer_percent) return { ...row, ...o };
  const cert = row.certificate_with_price != null ? discounted(row.certificate_with_price, offer.percent) : row.certificate_with_price;
  return { ...row, ...o, certificate_with_price: cert };
}

module.exports = { fromPackages, courseWith, runningOffers, offerFor, priceWith, discounted, forget };
