'use strict';

/**
 * cohesion.js — keeps wild-card artists out of a genre
 *
 * An artist can carry a genre tag without belonging to that scene (a pop star
 * credited on one alt-rock album). The check: an artist's most similar library
 * artists (artist_similar, cached by lib/similar.js) should mostly be artists the
 * genre also matched. An artist whose similar artists are almost all elsewhere is
 * dropped. Uses cached data only — never the network — and drops nobody it has
 * no evidence about.
 */

const MIN_POOL      = 8;    // genres matching fewer artists than this are left alone
const TOP           = 20;   // an artist's closest library artists that are compared
const MIN_NEIGHBORS = 5;    // fewer cached library neighbours than this is no evidence
const MIN_LINKS     = 2;    // neighbours that must be in the genre's pool to stay
const CHUNK         = 500;  // artists per query (SQLite's variable limit)

// artistId → closest library artist ids (best first, at most TOP). One source per
// artist, ListenBrainz before Last.fm, because each source's scores are its own scale.
function neighbours(db, artistIds) {
  const bySource = new Map();   // artistId → { source → [{ id, score }] }
  for (let i = 0; i < artistIds.length; i += CHUNK) {
    const chunk = artistIds.slice(i, i + CHUNK);
    const rows = db.prepare(`
      SELECT artist_id, source, similar_artist_id, score FROM artist_similar
      WHERE artist_id IN (${chunk.map(() => '?').join(',')})
        AND similar_artist_id IS NOT NULL AND similar_name != '__none__'
    `).all(...chunk);
    for (const r of rows) {
      if (r.similar_artist_id === r.artist_id) continue;
      const sources = bySource.get(r.artist_id) || bySource.set(r.artist_id, {}).get(r.artist_id);
      (sources[r.source] || (sources[r.source] = [])).push({ id: r.similar_artist_id, score: r.score || 0 });
    }
  }
  const out = new Map();
  for (const [artistId, sources] of bySource) {
    const list = sources.listenbrainz?.length ? sources.listenbrainz : (sources.lastfm || []);
    const ids  = [...new Set(list.sort((a, b) => b.score - a.score).map(n => n.id))].slice(0, TOP);
    out.set(artistId, ids);
  }
  return out;
}

/**
 * Artists of a genre's pool that don't belong to it.
 * artistIds: Set of library artist ids the genre matched → Set of ids to drop.
 */
function outliers(db, artistIds) {
  const dropped = new Set();
  if (artistIds.size < MIN_POOL) return dropped;
  const near = neighbours(db, [...artistIds]);
  for (const id of artistIds) {
    const list = near.get(id);
    if (!list || list.length < MIN_NEIGHBORS) continue;
    if (list.filter(n => artistIds.has(n)).length < MIN_LINKS) dropped.add(id);
  }
  return dropped;
}

module.exports = { outliers, neighbours, MIN_POOL, TOP, MIN_NEIGHBORS, MIN_LINKS };
