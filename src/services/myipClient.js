const net = require('net');
const logger = require('../utils/logger');

// HTTPS only: plain DNS-based lookups would be fooled by DNS interception
const PROVIDERS = [
  { name: 'cloudflare', url: 'https://1.1.1.1/cdn-cgi/trace', parse: text => (text.match(/^ip=(.+)$/m) || [])[1] },
  { name: 'ipify', url: 'https://api.ipify.org', parse: text => text.trim() },
  { name: 'aws', url: 'https://checkip.amazonaws.com', parse: text => text.trim() }
];

// Tries each provider in turn until one returns a valid address
async function getPublicIP() {
  for (const { name, url, parse } of PROVIDERS) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      const ip = parse(await response.text());
      if (response.ok && net.isIP(ip)) {
        return { success: true, ip, source: name };
      }
      logger.warn('Unusable public IP response', { provider: name, status: response.status });
    } catch (error) {
      logger.warn('Public IP provider failed', { provider: name, error: error.message });
    }
  }
  return { success: false, error: 'All public IP providers failed' };
}

module.exports = { getPublicIP };
