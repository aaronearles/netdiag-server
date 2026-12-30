const { execFile } = require('child_process');
const { promisify } = require('util');
const logger = require('../utils/logger');
const { isValidIPv4, isValidIPv6 } = require('../middleware/validator');

const execFileAsync = promisify(execFile);

// Convert IP address to PTR format for reverse lookup
function ipToPTR(ip) {
  if (isValidIPv4(ip)) {
    // Convert 8.8.8.8 to 8.8.8.8.in-addr.arpa
    const octets = ip.split('.');
    return `${octets.reverse().join('.')}.in-addr.arpa`;
  } else if (isValidIPv6(ip)) {
    // Convert IPv6 to reverse nibble format (ip6.arpa)
    // Remove colons and expand to full format, then reverse nibbles
    const expanded = expandIPv6(ip);
    const nibbles = expanded.replace(/:/g, '').split('').reverse().join('.');
    return `${nibbles}.ip6.arpa`;
  }
  return ip;
}

// Expand IPv6 address to full format
function expandIPv6(ip) {
  // Handle :: expansion
  if (ip.includes('::')) {
    const sides = ip.split('::');
    const left = sides[0] ? sides[0].split(':') : [];
    const right = sides[1] ? sides[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    const middle = Array(missing).fill('0');
    const all = [...left, ...middle, ...right];
    return all.map(seg => seg.padStart(4, '0')).join(':');
  }

  // No compression, just pad each segment
  return ip.split(':').map(seg => seg.padStart(4, '0')).join(':');
}

// Public resolvers that offer DNS over HTTPS on the same address
const DOH_RESOLVERS = ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9', '149.112.112.112',
  'cloudflare-dns.com', 'one.one.one.one', 'dns.google', 'dns.quad9.net'];
const RESOLVER_ALIASES = { cloudflare: '1.1.1.1', google: '8.8.8.8', quad9: '9.9.9.9', doh: '1.1.1.1' };

// Well-known public resolvers default to DoH, because plain port 53 traffic can
// be intercepted by the local gateway and answered by a different resolver.
function selectResolver(resolver, transport) {
  if (!resolver) return null;
  const lower = resolver.toLowerCase();
  const server = Object.hasOwn(RESOLVER_ALIASES, lower) ? RESOLVER_ALIASES[lower] : lower;
  return { server, transport: transport || (DOH_RESOLVERS.includes(server) ? 'doh' : 'udp') };
}

function resolverArgs({ server, transport }) {
  const args = [`@${server}`, '+time=2', '+tries=2'];
  // +tls-ca verifies the resolver's certificate against the system CA store
  if (transport === 'doh') args.push('+https', '+tls-ca', `+tls-hostname=${server}`);
  return args;
}

// resolver: result of selectResolver(), or null for the system resolver
async function queryDNS(hostname, type = 'A', resolver = null) {
  const timeout = 5000;
  const validTypes = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA', 'ANY', 'PTR'];

  let queryHostname = hostname;
  let queryType = type.toUpperCase();

  // Auto-detect reverse lookup: if hostname is an IP and type is A (default) or PTR (explicit), do PTR conversion
  const isIPAddress = isValidIPv4(hostname) || isValidIPv6(hostname);
  if (isIPAddress && (type === 'A' || queryType === 'PTR')) {
    queryType = 'PTR';
    queryHostname = ipToPTR(hostname);
    logger.debug(`${type === 'A' ? 'Auto-detected' : 'Explicit'} IP address, performing reverse lookup: ${queryHostname}`);
  }

  if (!validTypes.includes(queryType)) {
    throw new Error(`Invalid DNS record type: ${type}`);
  }

  try {
    logger.debug(`Executing DNS query for: ${queryHostname} type ${queryType}`);

    const { stdout, stderr } = await execFileAsync('dig', [...(resolver ? resolverArgs(resolver) : []), '+short', queryHostname, queryType], {
      timeout,
      maxBuffer: 1024 * 1024
    });

    if (stderr && stderr.trim()) {
      logger.warn(`DNS stderr output for ${hostname}`, { stderr: stderr.trim() });
    }

    // dig reports retries and transport errors as ';;' comment lines on stdout
    const answer = stdout.split('\n').filter(line => !line.startsWith(';')).join('\n');

    if (answer.trim().length === 0) {
      return {
        success: false,
        error: 'No DNS records found',
        records: []
      };
    }

    const records = parseDigOutput(answer, queryType);

    return {
      success: true,
      records,
      raw: stdout,
      queryType,  // Return actual query type used (PTR for reverse lookups)
      isReverseLookup: queryType === 'PTR'
    };
  } catch (error) {
    logger.error(`DNS query failed for ${hostname}`, {
      error: error.message,
      code: error.code
    });

    return {
      success: false,
      error: resolver && (error.code === 9 || error.killed)
        ? `No reply from resolver ${resolver.server} over ${resolver.transport}`
        : error.message,
      records: []
    };
  }
}

function parseDigOutput(output, type) {
  const lines = output.trim().split('\n').filter(line => line.length > 0);

  if (lines.length === 0) {
    return [];
  }

  switch(type) {
    case 'A':
    case 'AAAA':
    case 'CNAME':
    case 'NS':
      return lines.map(line => line.trim());

    case 'PTR':
      // PTR records: remove trailing dots from hostnames
      return lines.map(line => line.trim().replace(/\.$/, ''));

    case 'MX':
      return lines.map(line => {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2) {
          return {
            priority: parseInt(parts[0], 10),
            host: parts[1].replace(/\.$/, '')
          };
        }
        return { priority: 0, host: line.trim() };
      });

    case 'TXT':
      return lines.map(line => line.trim().replace(/^"|"$/g, ''));

    case 'SOA':
      return lines.map(line => line.trim());

    case 'ANY':
      return lines.map(line => line.trim());

    default:
      return lines.map(line => line.trim());
  }
}

module.exports = { queryDNS, selectResolver };
