// End-of-innings summary. Highlights are computed from stored data; the AI only
// rewords them and is rejected if it introduces a new number.
const db = require('./db');
const bus = require('./bus');
const llm = require('./llm');
const { oversText } = require('./cricket');

function highlights(inn) {
  const [batter, bat] = Object.entries(inn.batters).sort((a, b) => b[1].runs - a[1].runs)[0];
  const [bowler, bowl] = Object.entries(inn.bowlers)
    .sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
  const over = [...inn.overs].sort((a, b) => b.runs - a.runs)[0];
  return [
    `${batter} top-scored with ${bat.runs} off ${bat.balls} balls`,
    `${bowler} took ${bowl.wickets} for ${bowl.runs}`,
    `The biggest over was over ${over.over}, with ${over.runs} runs`,
  ];
}

const numbers = (text) => text.match(/\d+(\.\d+)?/g) || [];

async function create(matchId, game, inningsNo) {
  const inn = game.innings[inningsNo - 1];
  const list = highlights(inn);
  const facts = `${inn.team} scored ${inn.runs} for ${inn.wickets} in ${oversText(inn.legalBalls)} overs. ${list.join('. ')}.`;
  const reply = await llm.complete(
    'Rewrite these cricket facts as a two-sentence innings summary. Keep every number exactly as written and add no new facts.',
    facts, { timeoutMs: 10000 }
  );
  const allowed = new Set(numbers(facts));
  const useAi = reply && reply.length < 500 && numbers(reply).every((n) => allowed.has(n));
  const data = {
    gameNo: game.gameNo, innings: inningsNo, summary: useAi ? reply : facts,
    highlights: list, source: useAi ? 'ai' : 'template',
  };
  await db.query(
    'INSERT INTO summaries (match_id, game_no, innings, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [matchId, game.gameNo, inningsNo, data]
  );
  bus.publish(matchId, { type: 'summary', matchId, ...data });
}

module.exports = { create, highlights };
