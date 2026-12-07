'use strict';

/**
 * similar_fill.js — similar-artist data for every library artist, in the background
 *
 * fillSimilarArtists runs after the artist MBID fill. The genre filter
 * (lib/cohesion.js) reads artist_similar, so every artist needs its row set cached,
 * not just the ones a playlist rule happens to ask about. One request per artist,
 * about one a second: ListenBrainz by artist MBID, Last.fm by name when ListenBrainz
 * has nothing usable (and a key is set) or the artist has no MBID. Fetching and
 * caching is lib/similar.js; artists that already have rows are skipped, so a run
 * only does what is missing and a stopped run resumes.
 */

const similar   = require('./similar');
const logger    = require('../utils/logger');
const { sleep } = require('./sync/helpers');
const { getSettings } = require('../db/settings');

const PAUSE_MS     = 1000;   // between requests
const MAX_FAILURES = 5;      // consecutive artists that couldn't be fetched before stopping (backoff 2, 4, 8, 16 s)
const LOG_EVERY    = 50;

// artist_similar.similar_artist_id is set by name when a row is fetched; artists that
// joined the library since stay NULL. Link them (local only, no network).
function relinkSimilar(db) {
  const inLibrary = new Map();
  for (const r of db.prepare('SELECT artist_id, artist FROM tracks WHERE artist_id IS NOT NULL AND artist IS NOT NULL GROUP BY artist_id').all())
    inLibrary.set(r.artist.toLowerCase(), r.artist_id);
  const names = db.prepare("SELECT DISTINCT similar_name FROM artist_similar WHERE similar_artist_id IS NULL AND similar_name != '__none__'").all();
  const link  = db.prepare('UPDATE artist_similar SET similar_artist_id = ? WHERE similar_artist_id IS NULL AND similar_name = ?');
  let linked = 0;
  db.transaction(() => {
    for (const { similar_name } of names) {
      const id = inLibrary.get(similar_name.toLowerCase());
      if (id) { link.run(id, similar_name); linked++; }
    }
  })();
  return linked;
}

const hasRows = (db, artistId, source) =>
  !!db.prepare('SELECT 1 FROM artist_similar WHERE artist_id = ? AND source = ? LIMIT 1').get(artistId, source);

async function fillSimilarArtists(db) {
  const lfmKey = getSettings(db).lastfm_api_key;
  const linked = relinkSimilar(db);
  if (linked) logger.info('similar', `linked ${linked} similar-artist names to artists that joined the library`);

  // Artists with nothing cached from either source, and a way to fetch them.
  const todo = db.prepare(`
    SELECT t.artist_id, COALESCE(a.name, MIN(t.artist)) AS name, a.mbid
    FROM tracks t LEFT JOIN artists a ON a.artist_id = t.artist_id
    WHERE t.artist_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM artist_similar s WHERE s.artist_id = t.artist_id)
    GROUP BY t.artist_id
  `).all().filter(a => a.mbid || lfmKey);
  if (!todo.length) { logger.info('similar', 'similar artists cached for every artist — nothing to do'); return { ok: true, artists: 0 }; }
  logger.info('similar', `${todo.length} artists to fetch similar artists for (~${Math.ceil(todo.length * 1.2 / 60)} min)`);

  let failures = 0, done = 0;
  for (const a of todo) {
    const one = { artistId: a.artist_id, name: a.name };
    const opts = { lookupMbid: false };   // the MBID stages already ran
    let asked = false;
    if (a.mbid) {
      await similar.ensureSimilarArtists(db, [one], similar.SOURCES.LISTENBRAINZ, opts);
      asked = true;
      if (hasRows(db, a.artist_id, similar.SOURCES.LISTENBRAINZ)) {
        if (!similar.getSimilarArtists(db, a.artist_id, similar.SOURCES.LISTENBRAINZ).length && lfmKey) {
          await sleep(PAUSE_MS);
          await similar.ensureSimilarArtists(db, [one], similar.SOURCES.LASTFM, opts);   // nothing usable from ListenBrainz
        }
      }
    } else {
      await similar.ensureSimilarArtists(db, [one], similar.SOURCES.LASTFM, opts);
      asked = true;
    }
    const cached = hasRows(db, a.artist_id, similar.SOURCES.LISTENBRAINZ) || hasRows(db, a.artist_id, similar.SOURCES.LASTFM);
    if (asked) await sleep(PAUSE_MS);
    if (!cached) {   // a failed fetch is not cached — retried next run
      if (++failures >= MAX_FAILURES) {
        logger.warn('similar', `${failures} artists in a row failed — stopping, the rest is retried next run`);
        break;
      }
      await sleep(PAUSE_MS * 2 ** failures);
      continue;
    }
    failures = 0;
    if (++done % LOG_EVERY === 0) logger.info('similar', `${done}/${todo.length} artists done`);
  }
  logger.info('similar', `done — ${done} of ${todo.length} artists`);
  return { ok: true, artists: done, total: todo.length };
}

module.exports = { fillSimilarArtists, relinkSimilar };
