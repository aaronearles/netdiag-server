const express = require('express');
const path = require('path');
const whoisRoutes = require('./src/routes/whois');
const dnsRoutes = require('./src/routes/dns');
const portRoutes = require('./src/routes/port');
const pingRoutes = require('./src/routes/ping');
const sslRoutes = require('./src/routes/ssl');
const subdomainsRoutes = require('./src/routes/subdomains');
const httpRoutes = require('./src/routes/http');
const myipRoutes = require('./src/routes/myip');
const scanRoutes = require('./src/routes/scan');
const logger = require('./src/utils/logger');

const app = express();
const PORT = process.env.PORT || 3000;

// Number of reverse proxies in front of the app. Makes req.ip the real client
// address for rate limiting. Leave unset when clients connect directly, or they
// could spoof X-Forwarded-For.
const trustProxy = parseInt(process.env.TRUST_PROXY || '0', 10);
if (trustProxy > 0) {
  app.set('trust proxy', trustProxy);
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

app.use('/api', whoisRoutes);
app.use('/api', dnsRoutes);
app.use('/api', portRoutes);
app.use('/api', pingRoutes);
app.use('/api', sslRoutes);
app.use('/api', subdomainsRoutes);
app.use('/api', httpRoutes);
app.use('/api', myipRoutes);
app.use('/api', scanRoutes);

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Endpoint not found',
    timestamp: new Date().toISOString()
  });
});

app.use((err, req, res, next) => {
  // Client errors raised by middleware, e.g. malformed or oversized JSON
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({
      success: false,
      error: err.type === 'entity.parse.failed' ? 'Malformed JSON in request body' : err.message,
      timestamp: new Date().toISOString()
    });
  }

  logger.error('Unhandled error', {
    error: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method
  });

  res.status(500).json({
    success: false,
    error: 'Internal server error',
    timestamp: new Date().toISOString()
  });
});

const server = app.listen(PORT, () => {
  logger.info(`Whois HTTP service started on port ${PORT}`);
  logger.info(`Health check: http://localhost:${PORT}/health`);
  logger.info(`Web UI: http://localhost:${PORT}/`);
  logger.info(`API: http://localhost:${PORT}/api/whois/:target`);
});

process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully');
  server.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down gracefully');
  server.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
});

module.exports = app;
