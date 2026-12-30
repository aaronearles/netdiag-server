const express = require('express');
const router = express.Router();
const { validateHostname, validatePort, parseTimeout, parseFlag } = require('../middleware/validator');
const { portLimiter, portBatchLimiter } = require('../middleware/rateLimiter');
const portClient = require('../services/portClient');
const cache = require('../services/cache');
const logger = require('../utils/logger');
const { mapLimit } = require('../utils/concurrency');

const MAX_BATCH = 100;
const BATCH_CONCURRENCY = 20;
const MIN_TIMEOUT = 100;
const MAX_TIMEOUT = 10000;
const TIMEOUT_ERROR = `Invalid timeout. Must be between ${MIN_TIMEOUT} and ${MAX_TIMEOUT} ms`;

function badRequest(res, error) {
  return res.status(400).json({
    success: false,
    error,
    timestamp: new Date().toISOString()
  });
}

// Cached check. nocache skips the read but still stores the fresh result.
async function checkWithCache(host, port, { timeout, nocache }) {
  const cacheKey = `${host}:${port}`;
  const cached = nocache ? undefined : cache.get('port', cacheKey);

  // A timeout only proves the port is silent for as long as we waited, so do
  // not answer a more patient request with a less patient result.
  if (cached && !(cached.state === 'filtered' && cached.timeout_ms < timeout)) {
    return { success: true, data: cached, cached: true };
  }

  const result = await portClient.checkPort(host, port, timeout);
  if (!result.success) {
    return { success: false, error: result.error || 'Port check failed' };
  }

  const data = {
    resolved_ip: result.resolved_ip,
    open: result.open,
    state: result.state,
    reason: result.reason,
    response_time_ms: result.response_time_ms,
    timeout_ms: timeout
  };
  cache.set('port', cacheKey, data);
  return { success: true, data, cached: false };
}

function formatResult(host, port, { data, cached }) {
  return {
    success: true,
    host,
    resolved_ip: data.resolved_ip,
    port,
    open: data.open,
    state: data.state,
    reason: data.reason,
    response_time_ms: data.response_time_ms,
    timeout_ms: data.timeout_ms,
    cached
  };
}

// Accepts {host, port}, "host:port" or "[ipv6]:port"
function parseBatchTarget(target) {
  if (typeof target === 'string') {
    const match = target.trim().match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    return match ? { host: match[1] || match[2], port: match[3] } : {};
  }
  return target && typeof target === 'object' ? { host: target.host, port: target.port } : {};
}

router.post('/port/batch', portBatchLimiter, async (req, res) => {
  const startTime = Date.now();
  const body = req.body || {};
  const { targets } = body;

  if (!Array.isArray(targets) || targets.length === 0) {
    return badRequest(res, 'Request body must include a "targets" array with at least one target');
  }
  if (targets.length > MAX_BATCH) {
    return badRequest(res, `Maximum ${MAX_BATCH} targets per batch request`);
  }

  const timeout = parseTimeout(body.timeout ?? req.query.timeout, portClient.DEFAULT_TIMEOUT, MIN_TIMEOUT, MAX_TIMEOUT);
  if (timeout === null) {
    return badRequest(res, TIMEOUT_ERROR);
  }
  const nocache = parseFlag(body.nocache ?? req.query.nocache);

  try {
    const results = await mapLimit(targets, BATCH_CONCURRENCY, async (target) => {
      const { host, port } = parseBatchTarget(target);
      if (!validateHostname(host) || !validatePort(port)) {
        return { success: false, target, error: 'Invalid target. Use {"host": "...", "port": 443} or "host:443"' };
      }

      const portNum = parseInt(port, 10);
      const result = await checkWithCache(host, portNum, { timeout, nocache });
      return result.success
        ? formatResult(host, portNum, result)
        : { success: false, host, port: portNum, error: result.error };
    }, () => res.destroyed);

    logger.info('Port batch request', {
      ip: req.ip,
      targetCount: targets.length,
      openCount: results.filter(r => r && r.open).length,
      responseTime: Date.now() - startTime
    });

    return res.json({
      success: true,
      count: results.length,
      results,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Unexpected error in port batch route', {
      ip: req.ip,
      error: error.message,
      stack: error.stack
    });

    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      timestamp: new Date().toISOString()
    });
  }
});

router.get('/port/:host/:port', portLimiter, async (req, res) => {
  const { host, port } = req.params;
  const startTime = Date.now();

  if (!validateHostname(host)) {
    logger.warn('Invalid host validation', { host, ip: req.ip });
    return badRequest(res, 'Invalid host format');
  }

  if (!validatePort(port)) {
    logger.warn('Invalid port validation', { host, port, ip: req.ip });
    return badRequest(res, 'Invalid port number. Must be between 1 and 65535');
  }

  const timeout = parseTimeout(req.query.timeout, portClient.DEFAULT_TIMEOUT, MIN_TIMEOUT, MAX_TIMEOUT);
  if (timeout === null) {
    return badRequest(res, TIMEOUT_ERROR);
  }

  const portNum = parseInt(port, 10);

  try {
    const result = await checkWithCache(host, portNum, { timeout, nocache: parseFlag(req.query.nocache) });
    const responseTime = Date.now() - startTime;

    if (!result.success) {
      logger.error('Port check failed', { host, port: portNum, ip: req.ip, error: result.error, responseTime });

      return res.status(500).json({
        success: false,
        error: result.error,
        timestamp: new Date().toISOString()
      });
    }

    logger.info('Port check request', {
      host,
      port: portNum,
      state: result.data.state,
      ip: req.ip,
      cached: result.cached,
      responseTime
    });

    return res.json({
      ...formatResult(host, portNum, result),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Unexpected error in port check route', {
      host,
      port: portNum,
      ip: req.ip,
      error: error.message,
      stack: error.stack,
      responseTime: Date.now() - startTime
    });

    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      timestamp: new Date().toISOString()
    });
  }
});

module.exports = router;
