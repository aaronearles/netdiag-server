const http = require('http');
const https = require('https');
const net = require('net');

function formatName(name = {}) {
  return {
    common_name: name.CN,
    organization: name.O,
    organizational_unit: name.OU,
    country: name.C,
    state: name.ST,
    locality: name.L
  };
}

function formatCertificate(socket) {
  const cert = socket.getPeerCertificate();
  if (!cert || !cert.valid_to) return null;

  const notBefore = new Date(cert.valid_from);
  const notAfter = new Date(cert.valid_to);
  const now = new Date();
  const error = socket.authorizationError;

  return {
    subject: formatName(cert.subject),
    issuer: formatName(cert.issuer),
    validity: {
      not_before: notBefore.toISOString(),
      not_after: notAfter.toISOString(),
      days_remaining: Math.floor((notAfter - now) / 86400000),
      expired: now > notAfter,
      valid: now >= notBefore && now <= notAfter
    },
    subject_alt_names: (cert.subjectaltname || '')
      .split(', ')
      .filter(Boolean)
      .map(san => san.replace(/^(DNS|IP Address):/, '')),
    serial_number: cert.serialNumber,
    fingerprint_sha256: cert.fingerprint256,
    // Chain trust plus a name match against the SNI (or the URL host)
    trusted: socket.authorized,
    trust_error: error ? String(error.code || error.message || error) : null
  };
}

// Single request, redirects not followed, body discarded.
// url: URL object; hostHeader: optional Host override; sni: '' sends no SNI.
function probe({ url, hostHeader, sni, method, timeout }) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const isHttps = url.protocol === 'https:';
    let settled = false;
    let timer;
    let req;
    let remoteIp = null;
    let certificate = null;
    let tlsVersion = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve({
        remote_ip: remoteIp,
        tls_version: tlsVersion,
        certificate,
        response_time_ms: Date.now() - startTime,
        ...result
      });
    };

    const options = {
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method,
      agent: false,
      headers: {
        Host: hostHeader || url.host,
        'User-Agent': 'netdiag-server',
        Accept: '*/*'
      }
    };
    if (isHttps) {
      options.servername = sni;
      // Diagnostics: a bad certificate is reported (trusted/trust_error), not fatal
      options.rejectUnauthorized = false;
    }

    req = (isHttps ? https : http).request(options);
    timer = setTimeout(() => finish({
      success: false,
      error: `No HTTP response within ${timeout} ms`,
      reason: 'ETIMEDOUT'
    }), timeout);

    req.on('socket', (socket) => {
      socket.on('connect', () => { remoteIp = socket.remoteAddress; });
      socket.on('secureConnect', () => {
        certificate = formatCertificate(socket);
        tlsVersion = socket.getProtocol();
      });
    });

    req.on('response', (res) => finish({
      success: true,
      status: res.statusCode,
      status_text: res.statusMessage,
      location: res.headers.location || null,
      server: res.headers.server || null
    }));

    // Stays attached after finish(): destroying the request can emit late errors
    req.on('error', (err) => finish({
      success: false,
      error: err.message || 'Request failed',
      reason: err.code || (err.errors && err.errors[0].code) || 'UNKNOWN'
    }));

    req.end();
  });
}

function defaultSni(name) {
  return net.isIP(name) ? '' : name;
}

module.exports = { probe, defaultSni };
