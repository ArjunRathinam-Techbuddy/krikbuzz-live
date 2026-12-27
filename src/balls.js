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

async function ballsSince(matchId, since, limit = null) {
  const { rows } = await db.query(
    `SELECT match_id, seq, data, commentary, commentary_source FROM balls
     WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
    [matchId, since, limit]
  );
  return rows.map(toMessage);
}

async function lastBall(matchId, client = db) {
  const { rows } = await client.query(
    'SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
    [matchId]
  );
  return rows[0] || null;
}

module.exports = { ballsSince, lastBall, toMessage };
