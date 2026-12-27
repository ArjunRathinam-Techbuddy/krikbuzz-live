// Black-box tests of the required contract, against a real server and Postgres.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/krikbuzz_test';
process.env.ADMIN_PASSWORD = 'Admin@12345';
process.env.GEMINI_API_KEY = '';
process.env.GROQ_API_KEY = '';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const WebSocket = require('ws');
const app = require('../src/app');
const db = require('../src/db');
const hub = require('../src/hub');
const auth = require('../src/auth');

let server; let base; let fan; let admin; let wss;

async function call(method, path, body, token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const simulate = (balls) => call('POST', '/api/matches/demo/simulate', { balls }, admin);
const openOver = async () => (await call('GET', '/api/matches')).body.matches[0].openPrediction;

function collect(since, count) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo&since=${since}`);
    const timeout = setTimeout(() => reject(new Error(`got ${messages.length} of ${count}`)), 5000);
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type !== 'ball') return;
      messages.push(m);
      if (messages.length === count) { clearTimeout(timeout); ws.close(); resolve(messages); }
    });
    ws.on('error', reject);
  });
}

test.before(async () => {
  await db.query('DROP TABLE IF EXISTS predictions, chat, summaries, balls, matches, users');
  await db.migrate();
  await auth.seedAdmin();
  server = http.createServer(app);
  wss = hub.attach(server);
  await new Promise((done) => server.listen(0, done));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/login', { email: 'admin@krikbuzz.test', password: 'Admin@12345' })).body.token;
});

test.after(async () => {
  wss.clients.forEach((c) => c.terminate());
  wss.close();
  server.closeAllConnections();
  server.close();
  await new Promise((done) => setTimeout(done, 300));
  await db.pool.end();
});

test('health', async () => {
  assert.deepStrictEqual((await call('GET', '/api/health')).body, { status: 'ok' });
});

test('signup, login, and a role sent by the client is ignored', async () => {
  const creds = { email: 'fan@test.dev', password: 'secret123', name: 'Fan' };
  const signup = await call('POST', '/api/auth/signup', { ...creds, role: 'admin' });
  assert.strictEqual(signup.status, 201);
  assert.strictEqual(signup.body.user.role, 'fan');
  assert.ok(!('password_hash' in signup.body.user));
  assert.strictEqual((await call('POST', '/api/auth/signup', creds)).status, 409);
  assert.strictEqual((await call('POST', '/api/auth/login', { ...creds, password: 'wrong' })).status, 401);
  fan = (await call('POST', '/api/auth/login', creds)).body.token;
  assert.ok(fan);
});

test('simulate is admin only', async () => {
  assert.strictEqual((await call('POST', '/api/matches/demo/simulate', {})).status, 401);
  assert.strictEqual((await call('POST', '/api/matches/demo/simulate', {}, fan)).status, 403);
  assert.strictEqual((await simulate(8)).status, 200);
});

test('balls since seq are complete and ordered', async () => {
  const { body } = await call('GET', '/api/matches/demo/balls?since=3');
  assert.deepStrictEqual(body.balls.map((b) => b.seq), [4, 5, 6, 7, 8]);
  assert.ok(body.balls.every((b) => b.type === 'ball' && b.commentary));
});

test('a reconnecting socket gets missed balls first, then live ones', async () => {
  const received = collect(2, 12);
  await new Promise((done) => setTimeout(done, 20));
  await simulate(6);
  assert.deepStrictEqual((await received).map((b) => b.seq), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
});

test('scorecard totals match the last ball', async () => {
  const { body } = await call('GET', '/api/matches/demo/scorecard');
  const inn = body.innings.at(-1);
  assert.strictEqual(inn.batting.reduce((n, b) => n + b.runs, 0) + inn.extras, inn.runs);
});

test('a very long replay arrives complete, and bad since values are rejected', async () => {
  await db.query(`INSERT INTO balls (match_id, seq, game_no, innings, over_no, data, state)
    SELECT match_id, g, game_no, innings, over_no, data || jsonb_build_object('pad', repeat('x', 800)), state
    FROM (SELECT * FROM balls ORDER BY seq DESC LIMIT 1) b, generate_series(b.seq + 1, b.seq + 3000) g`);
  const last = (await call('GET', '/api/matches')).body.matches[0].lastSeq;
  const got = await collect(0, last);
  assert.ok(got.every((b, i) => b.seq === i + 1));
  for (const bad of ['999999999999', '%20', '-1', 'abc']) {
    assert.strictEqual((await call('GET', `/api/matches/demo/balls?since=${bad}`)).status, 400, bad);
  }
});

test('predictions: one per over, locked once it starts, then scored', async () => {
  const { innings, over } = await openOver();
  const send = (bucket, o = over) => call('POST', '/api/matches/demo/predictions', { innings, over: o, bucket }, fan);
  assert.strictEqual((await send('99')).status, 400);
  assert.strictEqual((await send('6-10')).status, 201);
  assert.strictEqual((await send('0-5')).status, 409, 'no second prediction');
  assert.strictEqual((await send('0-5', over - 1)).status, 409, 'started over is locked');
  for (let i = 0; i < 40 && (await openOver()).over <= over + 1; i += 1) await simulate(1);
  const { leaderboard } = (await call('GET', '/api/matches/demo/leaderboard')).body;
  if ((await openOver()).innings === innings) {
    assert.strictEqual(leaderboard[0].name, 'Fan');
    assert.ok([0, 3, 10].includes(leaderboard[0].points));
  }
});

test('chat: blocks abuse with 422 and limits to 5 per 10 seconds', async () => {
  const say = (text) => call('POST', '/api/matches/demo/chat', { text }, fan);
  assert.strictEqual((await say('you idiot')).status, 422);
  for (let i = 0; i < 4; i += 1) assert.strictEqual((await say(`hello ${i}`)).status, 201);
  assert.strictEqual((await say('one too many')).status, 429);
});

test('ask needs a token and returns an answer', async () => {
  assert.strictEqual((await call('POST', '/api/matches/demo/ask', { question: 'score?' })).status, 401);
  const res = await call('POST', '/api/matches/demo/ask', { question: 'who is the top scorer?' }, fan);
  assert.match(res.body.answer, /^Top scorer: /);
});
