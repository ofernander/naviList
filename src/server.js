require('dotenv').config();
const express = require('express');
const path = require('path');
const logger = require('./utils/logger');
// Initialise DB at startup
require('./db/index');

const app = express();
const PORT = process.env.PORT || 3000;

// Static files
app.use(express.static(path.join(__dirname, '..', 'public')));

// Body parsing
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// HTTP request logging
const LOG_SKIP = ['/logs/api/tail', '/logs/api/level'];
app.use((req, res, next) => {
  res.on('finish', () => {
    if (!LOG_SKIP.some(p => req.url.startsWith(p))) {
      if (res.statusCode === 304) {
        logger.debug('http', `${req.method} ${req.url} ${res.statusCode}`);
      } else {
        logger.info('http', `${req.method} ${req.url} ${res.statusCode}`);
      }
    }
  });
  next();
});

// Routes
app.get('/', (req, res) => res.redirect('/playlists'));
app.get('/health', (req, res) => res.json({ ok: true }));
app.get('/api/version', (req, res) => {
  const { version } = require('../package.json');
  res.json({ version });
});
app.use('/playlists', require('./lib/playlists'));
app.use('/library', require('./lib/library'));
app.use('/settings', require('./lib/settings'));
app.use('/nsp', require('./lib/nsp'));
// Which MusicBrainz server to use (settings are in the DB by now)
require('./providers/musicbrainz').configure(require('./db/settings').getSettings(require('./db/index')));
const syncModule = require('./lib/sync');
app.use('/sync', syncModule.router);
app.use('/sync', require('./lib/external_playlists'));   // LB / Last.fm playlist routes
syncModule.startAutoRefresh();
app.use('/status', require('./lib/status'));
app.use('/logs',   require('./lib/logs'));

// 404
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, '..', 'public', '404.html'));
});

// 500
app.use((err, req, res, next) => {
  logger.error('server', err.message, { stack: err.stack });
  res.status(500).sendFile(path.join(__dirname, '..', 'public', '404.html'));
});

app.listen(PORT, () => {
  logger.info('server', `naviList running on http://localhost:${PORT}`);
});

// Telemetry was removed; delete the install ID it left in the data folder. Never affects startup.
try { require('fs').rmSync(path.join(path.resolve(process.env.DATA_DIR || '/app/data'), 'thoth-install-id'), { force: true }); } catch (e) { /* ignored */ }
