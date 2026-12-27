const db = require('./db');
const bus = require('./bus');
const { lastBall } = require('./balls');
const { BUCKETS, bucketFor, pointsFor, openOver } = require('./cricket');
const { HttpError } = require('./errors');

async function predict(matchId, userId, { innings, over, bucket }) {
  if (!Number.isInteger(innings) || !Number.isInteger(over) || !BUCKETS.includes(bucket)) {
    throw new HttpError(400, 'Send integer innings and over, and bucket 0-5, 6-10 or 11+');
  }
  return db.withMatchLock(matchId, async (client) => {
    const open = openOver(await lastBall(matchId, client));
    if (innings !== open.innings || over !== open.over) {
      throw new HttpError(409, `Predictions are open only for innings ${open.innings}, over ${open.over}`, { open });
    }
    const { rowCount } = await client.query(
      `INSERT INTO predictions (user_id, match_id, game_no, innings, over_no, bucket)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [userId, matchId, open.gameNo, innings, over, bucket]
    );
    if (!rowCount) throw new HttpError(409, 'You have already predicted this over');
    return { gameNo: open.gameNo, innings, over, bucket };
  });
}

// Called once an over is complete, inside the same transaction as its last ball.
async function scoreOver(client, matchId, gameNo, delivery) {
  const actual = bucketFor(delivery.overRuns);
  for (const bucket of BUCKETS) {
    await client.query(
      `UPDATE predictions SET points = $1
       WHERE match_id = $2 AND game_no = $3 AND innings = $4 AND over_no = $5 AND bucket = $6 AND points IS NULL`,
      [pointsFor(bucket, actual), matchId, gameNo, delivery.innings, delivery.over, bucket]
    );
  }
}

async function leaderboard(matchId, limit = 20) {
  const { rows } = await db.query(
    `SELECT u.id AS "userId", u.name, SUM(p.points)::int AS points,
            COUNT(*) FILTER (WHERE p.points = 10)::int AS exact, COUNT(*)::int AS played
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.points IS NOT NULL
     GROUP BY u.id, u.name ORDER BY points DESC, exact DESC, u.id LIMIT $2`,
    [matchId, limit]
  );
  return rows.map((row, i) => ({ rank: i + 1, ...row }));
}

async function announce(matchId) {
  bus.publish(matchId, { type: 'leaderboard', matchId, leaderboard: await leaderboard(matchId) });
}

module.exports = { predict, scoreOver, leaderboard, announce };
