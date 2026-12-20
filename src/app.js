require('dotenv').config({ quiet: true });
const express = require('express');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./swagger');
const healthRoutes = require('./routes/health');
const userRoutes = require('./routes/users');
const designRoutes = require('./routes/designs');
const imageRoutes = require('./routes/images');
const designerRoutes = require('./routes/designers');
const orderRoutes = require('./routes/orders');
const studentRoutes = require('./routes/students');
const coursePaymentRoutes = require('./routes/coursePayments');
const courseRoutes = require('./routes/courses');
const certificateRoutes = require('./routes/certificates');
const ratingRoutes = require('./routes/ratings');
const dashboardRoutes = require('./routes/dashboard');
const storeRoutes = require('./routes/store');
const authRoutes = require('./routes/auth');
const checkoutRoutes = require('./routes/checkout');
const learnRoutes = require('./routes/learn');
const doubtRoutes = require('./routes/doubts');
const razorpayWebhookRoutes = require('./routes/razorpayWebhook');
const designPackageRoutes = require('./routes/designPackages');
const designRequestRoutes = require('./routes/designRequests');
const designOfferRoutes = require('./routes/designOffers');
const courseOfferRoutes = require('./routes/courseOffers');
const coursePackageRoutes = require('./routes/coursePackages');
const adminAuthRoutes = require('./routes/adminAuth');
const tenantRoutes = require('./routes/tenant');
const { adminGate } = require('./adminGate');

const app = express();

// Behind a reverse proxy (Traefik) the real visitor address is in X-Forwarded-For. Without this every visitor looks like the
// proxy, so the per-address limits below would lock everybody out together. TRUST_PROXY=0 turns it off when there is no proxy.
const trustProxy = process.env.TRUST_PROXY === undefined ? 1 : (Number.isNaN(Number(process.env.TRUST_PROXY)) ? process.env.TRUST_PROXY : Number(process.env.TRUST_PROXY));
if (trustProxy) app.set('trust proxy', trustProxy);
app.disable('x-powered-by'); // do not advertise the framework

// Safe browser defaults on every answer. The API only returns JSON and files, so nothing here can break a page.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); // the websites and the admin load its pictures and files
  next();
});

// One address can make at most RATE_LIMIT_PER_MINUTE (600) calls a minute, a wall against scraping and password guessing.
const RATE = Number(process.env.RATE_LIMIT_PER_MINUTE) || 600;
const calls = new Map();
setInterval(() => { const now = Date.now(); for (const [ip, c] of calls) if (now - c.start > 60e3) calls.delete(ip); }, 60e3).unref();
app.use('/api', (req, res, next) => {
  const now = Date.now();
  let c = calls.get(req.ip);
  if (!c || now - c.start > 60e3) { c = { start: now, n: 0 }; calls.set(req.ip, c); }
  if (++c.n > RATE) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'Too many requests. Please slow down and try again in a minute.' }); }
  next();
});

// Which websites may call this API from a browser (needed when the admin is hosted at a different address).
// CORS_ORIGIN = comma-separated addresses, e.g. https://thugilcreationadmin-v2.onrender.com ; "*" allows any site.
// Not set (the default, used in development with the Vite proxy) = no cross-site access.
const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
if (corsOrigins.includes('*')) app.use(cors());
else if (corsOrigins.length) app.use(cors({ origin: corsOrigins }));

app.use(razorpayWebhookRoutes); // before express.json(): it needs the raw body to check Razorpay's signature
// Public shop pages are the same for everyone: let the browser keep them for 30 seconds (and show the old copy for a couple
// of minutes while it fetches a fresh one), so moving between pages and coming back is instant.
const PUBLIC_READS = /^\/api\/store\/(categories|designs|courses|courses\/summary|courses\/\d+|offers|course-offers)$/;
app.use((req, res, next) => {
  if (req.method === 'GET' && PUBLIC_READS.test(req.path)) res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
  next();
});
app.use(express.json());
// The API documentation lists every route, so it is off on a production server. Set ENABLE_DOCS=1 to show it there,
// or DISABLE_DOCS=1 to hide it anywhere else.
const docsOn = process.env.DISABLE_DOCS === '1' ? false : (process.env.NODE_ENV === 'production' ? process.env.ENABLE_DOCS === '1' : true);
if (docsOn) {
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  app.get('/openapi.json', (req, res) => res.json(swaggerSpec));
}
// Every admin route needs an admin login (the shop's /api/store and /api/auth stay open; see adminGate.js).
// A closed-door answer is the same 401 for every address, so nothing about the routes is revealed.
app.use('/api', adminGate);
app.use(healthRoutes);
app.use(adminAuthRoutes);
app.use(tenantRoutes);
app.use(userRoutes);
app.use(designRoutes);
app.use(imageRoutes);
app.use(designerRoutes);
app.use(orderRoutes);
app.use(studentRoutes);
app.use(coursePaymentRoutes);
app.use(courseRoutes);
app.use(certificateRoutes);
app.use(ratingRoutes);
app.use(dashboardRoutes);
app.use(storeRoutes);
app.use(authRoutes);
app.use(checkoutRoutes);
app.use(learnRoutes);
app.use(doubtRoutes);
app.use(designPackageRoutes);
app.use(designRequestRoutes);
app.use(designOfferRoutes);
app.use(courseOfferRoutes);
app.use(coursePackageRoutes);

module.exports = app;
