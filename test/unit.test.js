const test = require('node:test');
const assert = require('node:assert');
const { applyBall, bucketFor, pointsFor, openOver } = require('../src/cricket');
const { isGrounded } = require('../src/commentary');
const { localCheck } = require('../src/moderation');
const { slidingWindow } = require('../src/rateLimit');
const ask = require('../src/ask');

const play = (outcomes, game = null) => outcomes.reduce((acc, o) => applyBall(acc.game, o), { game });
const dots = (n) => Array(n).fill({ runsBat: 0 });

test('wides and no-balls add runs but are not legal balls', () => {
  const { score } = play([{ extraType: 'wide' }, { extraType: 'noball', runsBat: 4 }, { runsBat: 1 }]);
  assert.strictEqual(score.runs, 7);
  assert.strictEqual(score.overs, '0.1');
  assert.strictEqual(score.runRate, 42);
});

test('an over completes on the sixth legal ball and records its runs', () => {
  const { delivery, game } = play([{ runsBat: 6 }, { extraType: 'wide' }, ...dots(5)]);
  assert.strictEqual(delivery.overComplete, true);
  assert.strictEqual(game.innings[0].overs[0].runs, 7);
});

test('ten wickets end the innings, then the chase has a target', () => {
  const first = play([{ runsBat: 4 }, ...Array(10).fill({ wicket: 'bowled' })]);
  assert.strictEqual(first.delivery.inningsComplete, true);
  const second = applyBall(first.game, { runsBat: 6 });
  assert.strictEqual(second.score.innings, 2);
  assert.strictEqual(second.score.target, 5);
  assert.match(second.game.result, /Mumbai Mariners won by 10 wickets/);
  assert.strictEqual(applyBall(second.game, { runsBat: 0 }).game.gameNo, 2, 'demo loops');
});

test('applyBall does not mutate the earlier state', () => {
  const { game } = play([{ runsBat: 1 }]);
  const before = JSON.stringify(game);
  applyBall(game, { runsBat: 6 });
  assert.strictEqual(JSON.stringify(game), before);
});

test('buckets and points', () => {
  assert.deepStrictEqual([0, 5, 6, 10, 11].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+']);
  assert.strictEqual(pointsFor('6-10', '6-10'), 10);
  assert.strictEqual(pointsFor('0-5', '6-10'), 3);
  assert.strictEqual(pointsFor('0-5', '11+'), 0);
});

test('only the first unstarted over is open', () => {
  const row = (over, innings = 1, done = false) => ({ game_no: 1, innings, over_no: over, data: { inningsComplete: done } });
  assert.deepStrictEqual(openOver(row(3)), { gameNo: 1, innings: 1, over: 4 });
  assert.deepStrictEqual(openOver(row(20)), { gameNo: 1, innings: 2, over: 1 });
  assert.deepStrictEqual(openOver(row(12, 2, true)), { gameNo: 2, innings: 1, over: 1 });
});

test('commentary that invents facts is rejected', () => {
  const d = { batter: 'R. Anand', bowler: 'B. Patil', nonStriker: 'K. Selvam', runsBat: 1, wicket: null };
  assert.ok(isGrounded('Anand nudges Patil away for a quick single.', d));
  for (const line of ['Anand smashes a huge six!', 'Anand is bowled!', 'Anand moves to 50.', 'Khan watches Anand run.']) {
    assert.ok(!isGrounded(line, d), line);
  }
});

test('word filter blocks abuse and allows cricket talk', () => {
  for (const t of ['you idiot', 'f u c k', 'fuuuuck this', 'sh1t', 'go die']) assert.ok(localCheck(t), t);
  for (const t of ['what a shot!', 'terrible bowling today', 'Scunthorpe', 'kill it lads']) assert.ok(!localCheck(t), t);
});

test('rate limit allows 5 per 10 seconds', () => {
  let now = 0;
  const allow = slidingWindow(5, 10000, () => now);
  assert.deepStrictEqual(Array.from({ length: 6 }, () => allow('a')), [true, true, true, true, true, false]);
  now = 10001;
  assert.ok(allow('a'));
});

test('ask answers from stored data and refuses the rest', async () => {
  const { game } = play([{ runsBat: 4 }, { runsBat: 6 }, { wicket: 'bowled' }]);
  assert.strictEqual((await ask.answer(game, 'Who is the top scorer?')).answer, 'Top scorer: R. Anand with 10 runs off 3 balls.');
  assert.match((await ask.answer(game, 'what is the score')).answer, /10\/1 in 0\.3 overs/);
  assert.match((await ask.answer(game, 'how many runs has Anand scored?')).answer, /10 runs/);
  assert.match((await ask.answer(game, 'who had the top score')).answer, /^Top scorer: R. Anand/);
  assert.match((await ask.answer(game, 'Who has scored the least runs?')).answer, /^Fewest runs so far: /);
  for (const q of ['Who will win?', 'What is the weather like?', 'Who was top scorer in IPL 2023?', 'What is his strike rate?']) {
    assert.strictEqual((await ask.answer(game, q)).answer, ask.REFUSAL, q);
  }
});

test('word filter catches common disguises without blocking normal words', () => {
  for (const t of ['@$$h013', 'fuuck', 'you idiots', 'k y s', 'f\u200buck', 'kiiiill yourself']) assert.ok(localCheck(t), t);
  for (const t of ['good shot!', 'Sunni from Chennai here', '100 off 45', 'class batting', 'see you all']) assert.ok(!localCheck(t), t);
});

test('ask respects team names, comparisons and over numbers', async () => {
  const { game } = play([{ runsBat: 4 }, ...dots(5), ...Array(10).fill({ wicket: 'bowled' }), { runsBat: 6 }]);
  const text = async (q) => (await ask.answer(game, q)).answer;
  assert.match(await text('How many runs have Chennai scored?'), /^Chennai Chargers 4\/10/);
  assert.match(await text('Top scorer for Mumbai?'), /H\. Desai with 6 runs/);
  assert.match(await text('Who scored more runs, Anand or Desai?'), /R\. Anand.*H\. Desai/);
  assert.match(await text('How many runs in over 1?'), /over 1/);
  assert.match(await text('Will you tell me the score?'), /Mumbai Mariners 6\/0/);
});

test('commentary rejects wrong run counts and lowercase player names', () => {
  const d = { batter: 'R. Anand', bowler: 'B. Patil', nonStriker: 'K. Selvam', runsBat: 1, wicket: null };
  for (const line of ['Anand runs three!', 'A dot ball from Patil.', 'khan watches Anand run.']) assert.ok(!isGrounded(line, d), line);
});
