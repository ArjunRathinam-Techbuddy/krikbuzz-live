// Drives the always-live demo match. State lives in the database (each ball row
// stores the game after it), so a restart carries on from the last ball.
const db = require('./db');
const bus = require('./bus');
const config = require('./config');
const commentary = require('./commentary');
const predictions = require('./predictions');
const summary = require('./summary');
const { lastBall, toMessage } = require('./balls');
const { applyBall, randomOutcome } = require('./cricket');

let timer = null;
let chain = Promise.resolve();
const cache = new Map(); // matchId -> { seq, state }, saves re-reading the state

async function previousBall(matchId, client) {
  const latest = await lastBall(matchId, client);
  if (!latest) return null;
  const hit = cache.get(matchId);
  return hit?.seq === latest.seq ? hit : lastBall(matchId, client, true);
}

async function bowl(matchId) {
  const { row, game } = await db.withMatchLock(matchId, async (client) => {
    const previous = await previousBall(matchId, client);
    const { game, delivery, score } = applyBall(previous?.state, randomOutcome());
    const row = {
      match_id: matchId, seq: (previous?.seq || 0) + 1, game_no: game.gameNo,
      data: { ...delivery, gameNo: game.gameNo, score, at: new Date().toISOString() },
    };
    await client.query(
      `INSERT INTO balls (match_id, seq, game_no, innings, over_no, data, state, commentary, commentary_source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'template')`,
      [matchId, row.seq, row.game_no, delivery.innings, delivery.over, row.data, game, commentary.template(delivery)]
    );
    if (delivery.overComplete) await predictions.scoreOver(client, matchId, game.gameNo, delivery);
    if (row.seq % 500 === 0) {
      await client.query('DELETE FROM balls WHERE match_id = $1 AND seq <= $2', [matchId, row.seq - Math.max(500, config.retainBalls)]);
    }
    return { row, game };
  });

  cache.set(matchId, { seq: row.seq, state: game });
  const d = row.data;
  bus.publish(matchId, toMessage({ ...row, commentary: commentary.template(d), commentary_source: 'template' }));
  // Everything below runs after the broadcast and never delays the next ball.
  const report = (e) => console.error('after-ball:', e.message);
  commentary.onBall(matchId, row.seq, d);
  if (d.overComplete) predictions.announce(matchId).catch(report);
  if (d.inningsComplete) summary.create(matchId, game, d.innings).catch(report);
  return row.seq;
}

// Balls from the timer and the admin endpoint are produced one at a time, so
// they are also published in sequence order.
function next(matchId = 'demo') {
  const result = chain.then(() => bowl(matchId));
  chain = result.catch(() => {});
  return result;
}

function start() {
  const tick = async () => {
    const started = Date.now();
    try {
      if (await bus.isLeader(config.ballIntervalMs * 3)) await next();
    } catch (err) {
      console.error('simulator:', err.message);
    }
    if (timer !== null) timer = setTimeout(tick, Math.max(0, config.ballIntervalMs - (Date.now() - started)));
  };
  timer = setTimeout(tick, 100);
}

function stop() {
  clearTimeout(timer);
  timer = null;
  return chain;
}

module.exports = { start, stop, next };
