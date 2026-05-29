const express = require('express');
const router = express.Router();
const { isValidDomain, hasShellMetacharacters } = require('../middleware/validator');
const { subdomainsLimiter } = require('../middleware/rateLimiter');
const subfinderClient = require('../services/subfinderClient');
const cache = require('../services/cache');
const logger = require('../utils/logger');

router.get('/subdomains/:domain', subdomainsLimiter, async (req, res) => {
  const domain = req.params.domain;
  const startTime = Date.now();

  if (!domain || hasShellMetacharacters(domain) || !isValidDomain(domain)) {
    logger.warn('Invalid domain for subdomain discovery', {
      domain,
      ip: req.ip
    });

    return res.status(400).json({
      success: false,
      error: 'Invalid domain format. Provide a valid domain name (not an IP address).',
      timestamp: new Date().toISOString()
    });
  }

  const cacheKey = domain;

  try {
    let cachedData = cache.get('subdomains', cacheKey);

    if (cachedData) {
      const responseTime = Date.now() - startTime;
      logger.info('Subdomains request', { domain, ip: req.ip, cached: true, responseTime });

      return res.json({
        success: true,
        domain,
        subdomains: cachedData.subdomains,
        count: cachedData.count,
        query_time_ms: responseTime,
        cached: true,
        timestamp: new Date().toISOString()
      });
    }

    const result = await subfinderClient.discoverSubdomains(domain);

    if (!result.success) {
      const responseTime = Date.now() - startTime;
      logger.error('Subdomain discovery failed', {
        domain,
        ip: req.ip,
        error: result.error,
        responseTime
      });

      return res.status(500).json({
        success: false,
        error: result.error || 'Subdomain discovery failed',
        timestamp: new Date().toISOString()
      });
    }

    const dataToCache = {
      subdomains: result.subdomains,
      count: result.count
    };

    cache.set('subdomains', cacheKey, dataToCache);

    const responseTime = Date.now() - startTime;
    logger.info('Subdomains request', { domain, ip: req.ip, cached: false, responseTime, count: result.count });

    return res.json({
      success: true,
      domain,
      subdomains: result.subdomains,
      count: result.count,
      query_time_ms: responseTime,
      cached: false,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    const responseTime = Date.now() - startTime;
    logger.error('Unexpected error in subdomains route', {
      domain,
      ip: req.ip,
      error: error.message,
      stack: error.stack,
      responseTime
    });

    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      timestamp: new Date().toISOString()
    });
  }
});

module.exports = router;
