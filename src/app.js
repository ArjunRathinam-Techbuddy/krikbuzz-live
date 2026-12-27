const path = require('path');
const express = require('express');
const db = require('./db');
const bus = require('./bus');
const auth = require('./auth');
const ask = require('./ask');
const predictions = require('./predictions');
const simulator = require('./simulator');
const moderation = require('./moderation');
const { slidingWindow } = require('./rateLimit');
const { ballsSince, lastBall } = require('./balls');
const { openOver, oversText, TEAMS } = require('./cricket');
const { HttpError } = require('./errors');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
  });
  next();
});
app.use(express.json({ limit: '10kb' }));

// JSONB does not keep key order, so list players in team order.
const inTeamOrder = (figures) => {
  const order = TEAMS.flatMap((t) => t.players);
  return Object.entries(figures).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
};
const card = (i) => ({
  team: i.team, runs: i.runs, wickets: i.wickets, overs: oversText(i.legalBalls), extras: i.extras,
  batting: inTeamOrder(i.batters).map(([name, b]) => ({ name, ...b })),
  bowling: inTeamOrder(i.bowlers).map(([name, b]) => ({ name, overs: oversText(b.balls), runs: b.runs, wickets: b.wickets })),
});

const chatLimit = slidingWindow(5, 10000);
const askLimit = slidingWindow(30, 60000);
const loginLimit = slidingWindow(30, 60000);

const handle = (fn) => (req, res, next) => fn(req, res).catch(next);
const limitLogin = (req, _res, next) => (loginLimit(req.ip) ? next() : next(new HttpError(429, 'Too many attempts, wait a minute')));

const match = handle(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM matches WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new HttpError(404, 'Match not found');
  req.match = rows[0];
  res.locals.next();
});
const withMatch = (req, res, next) => { res.locals.next = next; match(req, res, next); };

function textField(value, name, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new HttpError(400, `${name} must be 1 to ${max} characters`);
  return text;
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.post('/api/auth/signup', limitLogin, handle(async (req, res) => res.status(201).json(await auth.signup(req.body))));
app.post('/api/auth/login', limitLogin, handle(async (req, res) => res.json(await auth.login(req.body))));
app.get('/api/me', auth.requireAuth(), (req, res) => res.json({ user: req.user }));

app.get('/api/matches', handle(async (_req, res) => {
  const { rows } = await db.query('SELECT id, title FROM matches ORDER BY id');
  const matches = await Promise.all(rows.map(async (m) => {
    const ball = await lastBall(m.id);
    return { ...m, status: 'live', lastSeq: ball?.seq || 0, score: ball?.data.score || null, openPrediction: openOver(ball) };
  }));
  res.json({ matches });
}));

app.get('/api/matches/:id/balls', withMatch, handle(async (req, res) => {
  const since = Number(req.query.since ?? 0);
  if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'since must be a non-negative integer');
  res.json({ balls: await ballsSince(req.match.id, since) });
}));

// Full batting and bowling figures for the current game.
app.get('/api/matches/:id/scorecard', withMatch, handle(async (req, res) => {
  const ball = await lastBall(req.match.id, db, true);
  res.json({ result: ball?.state.result || null, score: ball?.data.score || null, innings: (ball?.state.innings || []).map(card) });
}));

app.get('/api/matches/:id/leaderboard', withMatch, handle(async (req, res) => {
  res.json({ leaderboard: await predictions.leaderboard(req.match.id) });
}));

app.post('/api/matches/:id/predictions', auth.requireAuth(), withMatch, handle(async (req, res) => {
  res.status(201).json({ prediction: await predictions.predict(req.match.id, req.user.id, req.body || {}) });
}));

app.get('/api/matches/:id/predictions/mine', auth.requireAuth(), withMatch, handle(async (req, res) => {
  const { rows } = await db.query(
    `SELECT game_no AS "gameNo", innings, over_no AS over, bucket, points FROM predictions
     WHERE user_id = $1 AND match_id = $2 ORDER BY game_no DESC, innings DESC, over_no DESC LIMIT 10`,
    [req.user.id, req.match.id]
  );
  res.json({ predictions: rows });
}));

app.get('/api/matches/:id/chat', withMatch, handle(async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, name, text, created_at AS at FROM chat WHERE match_id = $1 ORDER BY id DESC LIMIT 50`,
    [req.match.id]
  );
  res.json({ messages: rows.reverse() });
}));

app.post('/api/matches/:id/chat', auth.requireAuth(), withMatch, handle(async (req, res) => {
  const text = textField(req.body?.text, 'text', 300);
  // Checked before moderation, so blocked messages count and cannot burn AI quota.
  if (!chatLimit(`${req.user.id}:${req.match.id}`)) {
    throw new HttpError(429, 'Slow down: 5 messages per 10 seconds');
  }
  if (await moderation.isAbusive(text)) throw new HttpError(422, 'Message blocked: it looks abusive');
  const { rows } = await db.query(
    'INSERT INTO chat (match_id, user_id, name, text) VALUES ($1,$2,$3,$4) RETURNING id, name, text, created_at AS at',
    [req.match.id, req.user.id, req.user.name, text]
  );
  bus.publish(req.match.id, { type: 'chat', matchId: req.match.id, ...rows[0] });
  res.status(201).json({ message: rows[0] });
}));

app.post('/api/matches/:id/ask', auth.requireAuth(), withMatch, handle(async (req, res) => {
  const question = textField(req.body?.question, 'question', 200);
  if (!askLimit(String(req.user.id))) throw new HttpError(429, 'Too many questions, wait a minute');
  const ball = await lastBall(req.match.id, db, true);
  res.json(await ask.answer(ball?.state, question));
}));

app.get('/api/matches/:id/summaries', withMatch, handle(async (req, res) => {
  const { rows } = await db.query(
    'SELECT data FROM summaries WHERE match_id = $1 ORDER BY game_no DESC, innings DESC LIMIT 2',
    [req.match.id]
  );
  res.json({ summaries: rows.map((r) => r.data) });
}));

app.post('/api/matches/:id/simulate', auth.requireAuth('admin'), withMatch, handle(async (req, res) => {
  const count = req.body?.balls ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 36) throw new HttpError(400, 'balls must be 1 to 36');
  let lastSeq;
  for (let i = 0; i < count; i += 1) lastSeq = await simulator.next(req.match.id);
  res.json({ bowled: count, lastSeq });
}));

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message, ...err.details });
});

module.exports = app;
