const db = require('./db');

const toMessage = (row) => ({
  type: 'ball',
  matchId: row.match_id,
  seq: row.seq,
  ...row.data,
  score: row.data.score,
  commentary: row.commentary,
  commentarySource: row.commentary_source,
});

// A sequence number must be digits only and fit a Postgres INTEGER.
function parseSince(value) {
  if (!/^\d{1,10}$/.test(String(value))) return null;
  const n = Number(value);
  return n <= 2147483647 ? n : null;
}

async function ballsSince(matchId, since, limit = null) {
  const { rows } = await db.query(
    `SELECT match_id, seq, data, commentary, commentary_source FROM balls
     WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
    [matchId, since, limit]
  );
  return rows.map(toMessage);
}

// The game state is large, so it is only read when a caller needs it.
async function lastBall(matchId, client = db, withState = false) {
  const { rows } = await client.query(
    `SELECT match_id, seq, game_no, innings, over_no, data${withState ? ', state' : ''}
     FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1`,
    [matchId]
  );
  return rows[0] || null;
}

module.exports = { ballsSince, lastBall, toMessage, parseSince };
