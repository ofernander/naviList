'use strict';

/**
 * telemetry.js — anonymous usage statistics sent to Thoth
 *
 * Wraps the vendored thoth-client.cjs (copied verbatim from the Thoth repo; do not
 * edit it). On by default; TELEMETRY=false turns it off. See README
 * "Usage statistics / Telemetry" for what is sent.
 *
 * Never affects the app: the client swallows its own errors, and every field here
 * is read in its own try so a failed query leaves that field out.
 */

const path   = require('path');
const thoth  = require('./thoth-client.cjs');
const logger = require('../utils/logger');
const { getSettings } = require('../db/settings');
const { version } = require('../../package.json');

const APP_ID = 'ofernander/navilist';

const isSet = v => typeof v === 'string' && v.trim() !== '';

// Open-ended counts are bucketed so installs group on the dashboard.
function trackBucket(n) {
  if (n < 1000)   return '<1k';
  if (n < 10000)  return '1k-10k';
  if (n < 50000)  return '10k-50k';
  if (n < 100000) return '50k-100k';
  return '100k+';
}

function countBucket(n) {
  if (n === 0)  return '0';
  if (n <= 5)   return '1-5';
  if (n <= 20)  return '6-20';
  return '21+';
}

// Called by the client at every ping, so it reports current state.
// Only flags, buckets and small counts — never URLs, names, IDs or keys.
function customFields(db) {
  const out = {};
  const add = (name, read) => {
    try {
      const value = read();
      if (value !== undefined) out[name] = value;
    } catch (e) { /* field left out */ }
  };
  const count = sql => db.prepare(sql).get().n;

  let s = null;
  try { s = getSettings(db); } catch (e) { /* settings fields left out */ }
  if (s) {
    // "Configured" matches lib/status.js
    out.lastfm            = isSet(s.lastfm_api_key) && isSet(s.lastfm_username);
    out.listenbrainz      = isSet(s.listenbrainz_token) && isSet(s.listenbrainz_username);
    out.maloja            = isSet(s.maloja_url) && isSet(s.maloja_api_key);
    out.lidarr            = isSet(s.lidarr_url) && isSet(s.lidarr_api_key);
    out.lidarrAutoAdd     = s.lidarr_auto_add === 'true';
    out.deezerImages      = s.deezer_artist_images === 'true';
    out.nspEnabled        = isSet(s.nsp_path);
    out.musicbrainzServer = isSet(s.musicbrainz_url) ? 'custom' : 'public';
    out.folderFilter      = isSet(s.music_folder_ids);
  }

  // Library size is unknown until the first sync: leave it out rather than report 0.
  add('libraryCount', () => { const n = count('SELECT COUNT(*) AS n FROM libraries'); return n > 0 ? n : undefined; });
  add('trackCount',   () => { const n = count('SELECT COUNT(*) AS n FROM tracks');    return n > 0 ? trackBucket(n) : undefined; });

  add('rulesPlaylists',     () => countBucket(count("SELECT COUNT(*) AS n FROM navilist_playlists WHERE active = 1 AND type = 'navilist'")));
  add('scheduledPlaylists', () => countBucket(count('SELECT COUNT(*) AS n FROM navilist_playlists WHERE active = 1 AND refresh_cron IS NOT NULL')));
  add('importPlaylists',    () => countBucket(count("SELECT COUNT(*) AS n FROM navilist_playlists WHERE active = 1 AND type IN ('import', 'exportify')")));
  add('lbSubscriptions',    () => countBucket(count('SELECT COUNT(*) AS n FROM lb_subscriptions')));
  add('lastfmPlaylists',    () => countBucket(count('SELECT COUNT(*) AS n FROM lfm_playlists WHERE enabled = 1')));

  return out;
}

function start(db) {
  return thoth.start({
    app:     APP_ID,
    version,
    dataDir: path.resolve(process.env.DATA_DIR || '/app/data'),
    enabled: process.env.TELEMETRY !== 'false',
    core:    { runtime: process.env.NAVILIST_RUNTIME === 'docker' ? 'docker' : 'source' },
    custom:  () => customFields(db),
    debug:   msg => logger.debug('telemetry', msg),
  });
}

module.exports = { start, customFields };
