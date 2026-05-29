const { execFile } = require('child_process');
const { promisify } = require('util');
const logger = require('../utils/logger');

const execFileAsync = promisify(execFile);

const subfinderTimeout = parseInt(process.env.SUBFINDER_TIMEOUT || '120000', 10);

function parseSubfinderOutput(stdout) {
  const lines = stdout.trim().split('\n').filter(line => line.length > 0);
  const subdomains = [];

  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      subdomains.push({
        host: entry.host,
        source: entry.source
      });
    } catch (e) {
      logger.warn('Failed to parse subfinder JSON line', { line });
    }
  }

  return subdomains;
}

async function discoverSubdomains(domain) {
  try {
    logger.debug(`Executing subfinder for domain: ${domain}`);

    const { stdout, stderr } = await execFileAsync('subfinder', ['-d', domain, '-json', '-silent'], {
      timeout: subfinderTimeout,
      maxBuffer: 5 * 1024 * 1024
    });

    if (stderr && stderr.trim()) {
      logger.warn(`Subfinder stderr output for ${domain}`, { stderr: stderr.trim() });
    }

    if (!stdout || stdout.trim().length === 0) {
      return {
        success: true,
        domain,
        subdomains: [],
        count: 0
      };
    }

    const subdomains = parseSubfinderOutput(stdout);

    return {
      success: true,
      domain,
      subdomains,
      count: subdomains.length
    };
  } catch (error) {
    logger.error(`Subfinder query failed for ${domain}`, {
      error: error.message,
      code: error.code
    });

    return {
      success: false,
      error: error.killed ? 'Subdomain discovery timed out' : `Subdomain discovery failed: ${error.message}`
    };
  }
}

module.exports = { discoverSubdomains };
