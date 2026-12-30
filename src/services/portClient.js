const net = require('net');
const { lookup } = require('dns').promises;
const logger = require('../utils/logger');

const DEFAULT_TIMEOUT = 5000;

// open        - TCP handshake completed
// closed      - host answered with a reset
// filtered    - no answer before the timeout (typically a firewall drop)
// unreachable - network/host unreachable, or another socket error
// unresolved  - hostname did not resolve
function stateFromCode(code) {
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return 'closed';
  if (code === 'ETIMEDOUT') return 'filtered';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'unresolved';
  return 'unreachable';
}

// Dual-stack hosts fail with an AggregateError holding one error per address.
// Report the most informative one: an IPv6 ENETUNREACH should not hide an
// IPv4 refusal or timeout.
function errorCode(err) {
  const codes = (err.errors || [err]).map(e => e.code).filter(Boolean);
  return ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].find(c => codes.includes(c))
    || codes[0] || err.code || 'UNKNOWN';
}

async function checkPort(host, port, timeout = DEFAULT_TIMEOUT) {
  const startTime = Date.now();
  let resolved_ip;

  try {
    resolved_ip = (await lookup(host)).address;
  } catch (error) {
    logger.debug(`DNS lookup failed for ${host}`, { error: error.message });
    return {
      success: true,
      open: false,
      state: 'unresolved',
      reason: error.code || 'ENOTFOUND',
      resolved_ip: null,
      response_time_ms: Date.now() - startTime
    };
  }

  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ resolved_ip, response_time_ms: Date.now() - startTime, ...result });
    };

    const fail = (code) => finish({
      success: true,
      open: false,
      state: stateFromCode(code),
      reason: code
    });

    timer = setTimeout(() => fail('ETIMEDOUT'), timeout);

    socket.on('connect', () => finish({
      success: true,
      open: true,
      state: 'open',
      reason: null,
      resolved_ip: socket.remoteAddress || resolved_ip
    }));
    socket.on('error', (err) => fail(errorCode(err)));

    try {
      socket.connect(port, host);
    } catch (error) {
      finish({ success: false, error: error.message });
    }
  });
}

module.exports = { checkPort, DEFAULT_TIMEOUT };
