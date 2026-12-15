const { Router } = require('express');
const pool = require('../db');

const router = Router();

/**
 * @openapi
 * /health:
 *   get:
 *     tags: [Health]
 *     summary: Health check
 *     responses:
 *       200:
 *         description: Service is up
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string, example: ok }
 *                 uptime: { type: number, example: 12.3 }
 *                 timestamp: { type: string, format: date-time }
 */
router.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

/**
 * @openapi
 * /health/db:
 *   get:
 *     tags: [Health]
 *     summary: Database health check
 *     responses:
 *       200:
 *         description: Database is reachable
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string, example: ok }
 *                 latencyMs: { type: number, example: 4 }
 *       503:
 *         description: Database is unreachable
 */
router.get('/health/db', async (req, res) => {
  const start = Date.now();
  try {
    await pool.query('select 1');
    res.status(200).json({ status: 'ok', latencyMs: Date.now() - start }); // no database name: this address is public
  } catch (err) {
    console.error('DB health check failed:', err.message);
    res.status(503).json({ status: 'error' });
  }
});

module.exports = router;
