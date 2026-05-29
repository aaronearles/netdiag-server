const express = require('express');
const path = require('path');
const whoisRoutes = require('./src/routes/whois');
const dnsRoutes = require('./src/routes/dns');
const portRoutes = require('./src/routes/port');
const pingRoutes = require('./src/routes/ping');
const sslRoutes = require('./src/routes/ssl');
const subdomainsRoutes = require('./src/routes/subdomains');
const logger = require('./src/utils/logger');

const app = express();
const PORT = process.env.PORT || 3000;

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

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Endpoint not found',
    timestamp: new Date().toISOString()
  });
});

app.use((err, req, res, next) => {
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
