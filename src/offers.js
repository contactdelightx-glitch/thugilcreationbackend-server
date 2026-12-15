// Design offers. The price a shopper sees, and pays, is worked out here and nowhere else, so the shop pages,
// the cart and the checkout always agree. While an offer is running, a design's final_price is the discounted price and
// its listing_rate keeps the price before the offer (so the shop shows it crossed out with "% off").
const pool = require('./db');

const TTL_MS = 5000; // the running offers are read at most every 5 seconds
let cache = { at: 0, offers: null };
const forget = () => { cache = { at: 0, offers: null }; };

/** the offers running right now, each with the designs it covers (scope "all" covers every paid design) */
async function runningOffers(db = pool) {
  if (cache.offers && Date.now() - cache.at < TTL_MS) return cache.offers;
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.percent::float AS percent, o.scope, o.starts_at, o.ends_at,
            COALESCE(array_agg(i.design_category || ':' || i.design_id) FILTER (WHERE i.offer_id IS NOT NULL), '{}') AS items
       FROM design_offers o LEFT JOIN design_offer_items i ON i.offer_id = o.id
      WHERE o.is_active AND o.starts_at <= NOW() AND o.ends_at > NOW()
        AND (o.name LIKE 'TMP %') = $1 -- the tests' throwaway offers (named "TMP …") only ever run in tests, and real offers never do
      GROUP BY o.id`, [process.env.OFFERS_TEST === '1']);
  cache = { at: Date.now(), offers: rows.map((o) => ({ ...o, items: new Set(o.items) })) };
  return cache.offers;
}

/** the best offer for one design: the highest percentage among those that cover it. Free designs never have one. */
function offerFor(offers, category, id, price) {
  if (category === 'free_image' || !(Number(price) > 0)) return null;
  let best = null;
  for (const o of offers) {
    if (o.scope === 'selected' && !o.items.has(`${category}:${id}`)) continue;
    if (!best || o.percent > best.percent) best = o;
  }
  return best;
}

const discounted = (price, percent) => Math.max(1, Math.round((Number(price) * (100 - percent)) / 100)); // whole rupees, never below ₹1

/** a design row ({ category, id, listing_rate, final_price }) with any running offer applied */
function withOffer(row, offers) {
  const base = Number(row.final_price);
  const o = offerFor(offers, row.category, Number(row.id), base);
  if (!o) return { ...row, offer_percent: null };
  const now = discounted(base, o.percent);
  if (now >= base) return { ...row, offer_percent: null };
  return { ...row, final_price: now, listing_rate: Math.max(Number(row.listing_rate) || 0, base), price_before_offer: base, offer_percent: o.percent, offer_name: o.name, offer_ends_at: o.ends_at };
}

module.exports = { runningOffers, withOffer, offerFor, discounted, forget };
