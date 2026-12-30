const express = require('express');
const router = express.Router();
const { validateHostname, validatePort, isValidDomain, parseTimeout } = require('../middleware/validator');
const { httpLimiter } = require('../middleware/rateLimiter');
const httpClient = require('../services/httpClient');
const logger = require('../utils/logger');

const DEFAULT_TIMEOUT = 10000;
const MIN_TIMEOUT = 100;
const MAX_TIMEOUT = 20000;

function badRequest(res, error) {
  return res.status(400).json({
    success: false,
    error,
    timestamp: new Date().toISOString()
  });
}

function parseUrl(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !validateHostname(hostname)) {
    return null;
  }
  return url;
}

// "name", "name:port" or "[ipv6]:port" -> bare name, or null if invalid
function hostHeaderName(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(?:\[([^\]]+)\]|([^:]+))(?::(\d+))?$/);
  if (!match) return null;
  const name = match[1] || match[2];
  if (name !== name.trim() || !validateHostname(name)) return null;
  return match[3] === undefined || validatePort(match[3]) ? name : null;
}

// Never cached: used to verify changes as they happen
router.get('/http', httpLimiter, async (req, res) => {
  const { host, sni } = req.query;

  const url = parseUrl(req.query.url);
  if (!url) {
    return badRequest(res, 'Invalid or missing url. Must be http:// or https:// without credentials');
  }

  const headerName = host === undefined ? url.hostname.replace(/^\[|\]$/g, '') : hostHeaderName(host);
  if (!headerName) {
    return badRequest(res, 'Invalid host. Must be a hostname with an optional port');
  }
  if (sni !== undefined && (typeof sni !== 'string' || !isValidDomain(sni))) {
    return badRequest(res, 'Invalid sni. Must be a hostname');
  }

  const method = String(req.query.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD'].includes(method)) {
    return badRequest(res, 'Invalid method. Valid methods: GET, HEAD');
  }

  const timeout = parseTimeout(req.query.timeout, DEFAULT_TIMEOUT, MIN_TIMEOUT, MAX_TIMEOUT);
  if (timeout === null) {
    return badRequest(res, `Invalid timeout. Must be between ${MIN_TIMEOUT} and ${MAX_TIMEOUT} ms`);
  }

  try {
    const serverName = sni || httpClient.defaultSni(headerName);
    const result = await httpClient.probe({ url, hostHeader: host, sni: serverName, method, timeout });

    // Query strings can hold secrets, so log only the origin
    logger.info('HTTP probe request', {
      origin: url.origin,
      host: host || url.host,
      status: result.status,
      reason: result.reason,
      ip: req.ip,
      responseTime: result.response_time_ms
    });

    return res.status(result.success ? 200 : 500).json({
      success: result.success,
      url: url.href,
      host: host || url.host,
      sni: url.protocol === 'https:' ? serverName || null : null,
      method,
      ...result,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Unexpected error in HTTP probe route', {
      origin: url.origin,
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

module.exports = router;
