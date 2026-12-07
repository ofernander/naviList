'use strict';

// Telemetry wiring tests. Run with `npm test`. The real Thoth client never runs:
// start() is replaced on the cached module object, which telemetry.js shares.

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('node:os');
const fs       = require('node:fs');
const path     = require('node:path');
const Database = require('better-sqlite3');

process.env.DATA_DIR  = fs.mkdtempSync(path.join(os.tmpdir(), 'navilist-test-'));
process.env.LOG_LEVEL = 'error';
require('../src/utils/logger').setLevel?.('error');

const thoth = require('../src/lib/thoth-client.cjs');
let passed = null;
thoth.start = options => { passed = options; return { stop() {} }; };

const schema    = require('../src/db/schema');
const telemetry = require('../src/lib/telemetry');
const pkg       = require('../package.json');

function freshDb() {
  const db = new Database(':memory:');
  schema(db);
  return db;
}

function startWith(env) {
  const saved = process.env.TELEMETRY;
  if (env === undefined) delete process.env.TELEMETRY; else process.env.TELEMETRY = env;
  try {
    telemetry.start(freshDb());
    return passed;
  } finally {
    if (saved === undefined) delete process.env.TELEMETRY; else process.env.TELEMETRY = saved;
  }
}

test('no test-only client options are passed (endpoint, initialDelayMs)', () => {
  const o = startWith(undefined);
  assert.equal('endpoint' in o, false);
  assert.equal('initialDelayMs' in o, false);
});

test('app ID, version and an absolute data dir', () => {
  const o = startWith(undefined);
  assert.equal(o.app, 'ofernander/navilist');
  assert.equal(o.version, pkg.version);
  assert.equal(path.isAbsolute(o.dataDir), true);
});

test('TELEMETRY: on unless exactly "false"', () => {
  assert.equal(startWith(undefined).enabled, true);
  assert.equal(startWith('').enabled, true);
  assert.equal(startWith('true').enabled, true);
  assert.equal(startWith('false').enabled, false);
});

test('fresh DB: only scalars, library size left out before first sync', () => {
  const fields = telemetry.customFields(freshDb());
  for (const v of Object.values(fields)) assert.ok(['string', 'number', 'boolean'].includes(typeof v));
  assert.equal('trackCount' in fields, false);
  assert.equal('libraryCount' in fields, false);
  assert.equal(fields.lastfm, false);
  assert.equal(fields.musicbrainzServer, 'public');
  assert.equal(fields.rulesPlaylists, '0');
});

test('configured install: flags and buckets, no setting values leak', () => {
  const db = freshDb();
  const secrets = {
    lastfm_api_key: 'LFMKEY', lastfm_username: 'lfmuser',
    listenbrainz_token: 'LBTOKEN', listenbrainz_username: 'lbuser',
    lidarr_url: 'http://lidarr.local:8686', lidarr_api_key: 'LIDKEY',
    musicbrainz_url: 'http://mb.local:5000', music_folder_ids: '1,2', nsp_path: '/nsp',
  };
  const put = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(secrets)) put.run(k, v);
  put.run('lidarr_auto_add', 'true');
  const lib = db.prepare('INSERT INTO libraries (id, name, synced_at) VALUES (?, ?, 0)');
  lib.run('1', 'Mine'); lib.run('2', 'Partner');
  const tr = db.prepare('INSERT INTO tracks (id, title, synced_at) VALUES (?, ?, 0)');
  for (let i = 0; i < 1500; i++) tr.run(`t${i}`, `Song ${i}`);
  const pl = db.prepare(`INSERT INTO navilist_playlists (navidrome_id, name, type, active, created_at, refresh_cron)
                         VALUES (?, ?, 'navilist', 1, 0, ?)`);
  for (let i = 0; i < 7; i++) pl.run(`p${i}`, `Playlist ${i}`, i < 2 ? '0 6 * * *' : null);

  const fields = telemetry.customFields(db);
  assert.equal(fields.lastfm, true);
  assert.equal(fields.listenbrainz, true);
  assert.equal(fields.maloja, false);
  assert.equal(fields.lidarr, true);
  assert.equal(fields.lidarrAutoAdd, true);
  assert.equal(fields.musicbrainzServer, 'custom');
  assert.equal(fields.folderFilter, true);
  assert.equal(fields.nspEnabled, true);
  assert.equal(fields.libraryCount, 2);
  assert.equal(fields.trackCount, '1k-10k');
  assert.equal(fields.rulesPlaylists, '6-20');
  assert.equal(fields.scheduledPlaylists, '1-5');

  const sent = JSON.stringify(fields);
  for (const v of [...Object.values(secrets), 'Mine', 'Partner', 'Playlist 0'])
    assert.equal(sent.includes(v), false, `custom fields contain "${v}"`);
});
