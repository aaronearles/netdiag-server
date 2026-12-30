const express = require('express');
const router = express.Router();
const { parseFlag } = require('../middleware/validator');
const { myipLimiter } = require('../middleware/rateLimiter');
const myipClient = require('../services/myipClient');
const cache = require('../services/cache');
const logger = require('../utils/logger');

const CACHE_KEY = 'egress';

router.get('/myip', myipLimiter, async (req, res) => {
  try {
    const cachedData = parseFlag(req.query.nocache) ? undefined : cache.get('myip', CACHE_KEY);
    const result = cachedData || await myipClient.getPublicIP();

    if (!result.success) {
      logger.error('Public IP lookup failed', { ip: req.ip, error: result.error });
      return res.status(500).json({
        success: false,
        error: result.error,
        timestamp: new Date().toISOString()
      });
    }

    if (!cachedData) cache.set('myip', CACHE_KEY, result);
    logger.info('Public IP request', { ip: req.ip, cached: Boolean(cachedData) });

    return res.json({
      ...result,
      cached: Boolean(cachedData),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Unexpected error in public IP route', { ip: req.ip, error: error.message, stack: error.stack });
    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      timestamp: new Date().toISOString()
    });
  }
});

module.exports = router;
