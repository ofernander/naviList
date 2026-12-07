const express = require('express');
const router = express.Router();
const path = require('path');
const db = require('../db/index');
const navidrome = require('../providers/navidrome');
const lidarr    = require('../providers/lidarr');
const logger = require('../utils/logger');
const { getSettings } = require('../db/settings');

router.post('/test-navidrome', async (req, res) => {
  const { navidrome_url, navidrome_user, navidrome_password } = req.body;
  const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  db.transaction(() => {
    upsert.run('navidrome_url',      navidrome_url      || '');
    upsert.run('navidrome_user',     navidrome_user     || '');
    upsert.run('navidrome_password', navidrome_password || '');
  })();
  const result = await navidrome.ping(db);
  logger.info('settings', `navidrome test → ${result.ok ? 'ok' : result.error}`);
  res.json(result);
});

// Test a MusicBrainz server (the values on the form, not yet saved).
router.post('/test-musicbrainz', async (req, res) => {
  const result = await require('../providers/musicbrainz').ping(req.body);
  logger.info('settings', `musicbrainz test → ${result.ok ? `ok (${result.ms}ms)` : result.error}`);
  res.json(result);
});

router.get('/music-folders', async (req, res) => {
  try {
    const folders = await navidrome.getMusicFolders(db);
    res.json({ ok: !!folders, folders: folders || [] });
  } catch (e) {
    res.json({ ok: false, error: e.message, folders: [] });
  }
});

router.post('/test-lidarr', async (req, res) => {
  const { lidarr_url, lidarr_api_key } = req.body;
  const result = await lidarr.ping({ lidarr_url, lidarr_api_key });
  logger.info('settings', `lidarr test → ${result.ok ? 'ok' : result.error}`);
  res.json(result);
});

router.get('/lidarr-profiles', async (req, res) => {
  try {
    const profiles = await lidarr.getAllProfiles(getSettings(db));
    res.json({ ok: true, ...profiles });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// GET /settings/api — return saved settings as JSON
router.get('/api', (req, res) => {
  res.json({ ok: true, settings: getSettings(db) });
});

router.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', '..', 'public', 'settings.html'));
});

router.post('/', (req, res) => {
  const fields = [
    'navidrome_url', 'navidrome_user', 'navidrome_password',
    'music_folder_ids',
    'lastfm_api_key', 'lastfm_username',
    'listenbrainz_token', 'listenbrainz_username',
    'maloja_url', 'maloja_api_key',
    'lidarr_url', 'lidarr_api_key', 'lidarr_root_folder',
    'lidarr_quality_profile_id', 'lidarr_metadata_profile_id',
    'lidarr_auto_add',
    'deezer_artist_images',
    'nsp_path',
    'fuzzy_match_threshold',
    'musicbrainz_url', 'musicbrainz_api_key', 'musicbrainz_delay_ms'
  ];

  const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  const upsertMany = db.transaction((data) => {
    for (const [k, v] of Object.entries(data)) upsert.run(k, v);
  });

  // Handle music_folder_ids as array from checkboxes
  const body = { ...req.body };
  if (Array.isArray(body.music_folder_ids)) {
    body.music_folder_ids = body.music_folder_ids.join(',');
  } else if (!body.music_folder_ids) {
    body.music_folder_ids = '';
  }

  const data = {};
  fields.forEach(f => { if (body[f] !== undefined) data[f] = body[f]; });
  upsertMany(data);
  require('../providers/musicbrainz').configure(getSettings(db));   // a new server applies without a restart

  logger.info('settings', 'credentials saved');
  res.redirect('/settings');
});

module.exports = router;
