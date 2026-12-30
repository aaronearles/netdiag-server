const express = require('express');
const router = express.Router();
const { validateHostname, validatePort, parseTimeout } = require('../middleware/validator');
const { scanLimiter } = require('../middleware/rateLimiter');
const portClient = require('../services/portClient');
const logger = require('../utils/logger');
const { mapLimit } = require('../utils/concurrency');

const MAX_HOSTS = 8;
const MAX_PORTS = 64;
const CONCURRENCY = 10;
const DEFAULT_TIMEOUT = 1500;
const MIN_TIMEOUT = 100;
const MAX_TIMEOUT = 3000;

let scanRunning = false;

function badRequest(res, error) {
  return res.status(400).json({
    success: false,
    error,
    timestamp: new Date().toISOString()
  });
}

// Accepts [22, 443, "8000-8010"] or "22,443,8000-8010".
// Returns unique ports in order; throws with a user-facing message.
function parsePorts(input) {
  const parts = Array.isArray(input) ? input : String(input ?? '').split(',');
  const ports = new Set();

  for (const part of parts) {
    const text = String(part).trim();
    const [first, last = first] = text.split('-');
    if (!/^\d+(-\d+)?$/.test(text) || !validatePort(first) || !validatePort(last) || Number(first) > Number(last)) {
      throw new Error(`Invalid port or range: "${text.slice(0, 20)}"`);
    }
    for (let port = Number(first); port <= Number(last); port++) {
      ports.add(port);
      if (ports.size > MAX_PORTS) {
        throw new Error(`Maximum ${MAX_PORTS} ports per scan`);
      }
    }
  }

  return [...ports];
}

router.post('/scan', scanLimiter, async (req, res) => {
  const startTime = Date.now();
  const body = req.body || {};

  if (!Array.isArray(body.hosts) || body.hosts.length === 0) {
    return badRequest(res, 'Request body must include a "hosts" array with at least one host');
  }
  const hosts = [...new Set(body.hosts)];
  if (hosts.length > MAX_HOSTS) {
    return badRequest(res, `Maximum ${MAX_HOSTS} hosts per scan`);
  }
  if (!hosts.every(validateHostname)) {
    return badRequest(res, 'Invalid host format. Hosts must be IP addresses or hostnames (no CIDR ranges)');
  }

  let ports;
  try {
    ports = parsePorts(body.ports);
  } catch (error) {
    return badRequest(res, error.message);
  }

  const timeout = parseTimeout(body.timeout, DEFAULT_TIMEOUT, MIN_TIMEOUT, MAX_TIMEOUT);
  if (timeout === null) {
    return badRequest(res, `Invalid timeout. Must be between ${MIN_TIMEOUT} and ${MAX_TIMEOUT} ms`);
  }

  if (scanRunning) {
    return res.status(429).json({
      success: false,
      error: 'Another scan is already running, please try again later',
      timestamp: new Date().toISOString()
    });
  }

  scanRunning = true;
  try {
    // Port-major order spreads the load across hosts instead of hammering one.
    const probes = ports.flatMap(port => hosts.map(host => ({ host, port })));
    const checks = await mapLimit(
      probes,
      CONCURRENCY,
      ({ host, port }) => portClient.checkPort(host, port, timeout),
      () => res.destroyed // stop if the client went away
    );

    if (res.destroyed) {
      logger.info('Scan aborted by client', { hosts, ip: req.ip });
      return;
    }

    const results = hosts.map((host, h) => {
      const hostPorts = ports.map((port, p) => {
        const check = checks[p * hosts.length + h];
        return {
          port,
          state: check.state || 'error',
          reason: check.reason ?? check.error ?? null,
          response_time_ms: check.response_time_ms
        };
      });
      return {
        host,
        resolved_ip: checks[h].resolved_ip,
        open_ports: hostPorts.filter(p => p.state === 'open').map(p => p.port),
        ports: hostPorts
      };
    });

    const duration = Date.now() - startTime;
    logger.info('Scan request', { hosts, portCount: ports.length, ip: req.ip, responseTime: duration });

    return res.json({
      success: true,
      host_count: hosts.length,
      port_count: ports.length,
      timeout_ms: timeout,
      duration_ms: duration,
      results,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Unexpected error in scan route', { ip: req.ip, error: error.message, stack: error.stack });
    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      timestamp: new Date().toISOString()
    });
  } finally {
    scanRunning = false;
  }
});

module.exports = router;
