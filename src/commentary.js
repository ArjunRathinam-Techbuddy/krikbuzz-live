// One line of commentary per ball. The ball is broadcast first; commentary
// follows as a separate message, so a slow AI never delays the live feed.
const db = require('./db');
const bus = require('./bus');
const llm = require('./llm');
const config = require('./config');
const hub = require('./hub');
const { TEAMS } = require('./cricket');

const ALL_PLAYERS = TEAMS.flatMap((t) => t.players);
const queue = [];
let timer = null;

function template(d) {
  const who = `${d.bowler} to ${d.batter}`;
  if (d.wicket) return `${who}: OUT! ${d.playerOut} is ${d.wicket === 'lbw' ? 'given lbw' : d.wicket}.`;
  if (d.extraType === 'wide') return `${who}: wide, an extra run.`;
  if (d.extraType === 'noball') return `${who}: no-ball${d.runsBat ? `, and ${d.runsBat} off the bat` : ''}.`;
  if (d.runsBat === 6) return `${who}: SIX! That has gone all the way.`;
  if (d.runsBat === 4) return `${who}: FOUR! Races to the boundary.`;
  if (d.runsBat === 0) return `${who}: dot ball.`;
  return `${who}: ${d.runsBat} run${d.runsBat > 1 ? 's' : ''}.`;
}

// Reject any AI line that claims something the ball data does not say.
function isGrounded(line, d) {
  if (typeof line !== 'string' || line.length < 5 || line.length > 160) return false;
  if (/\d/.test(line)) return false; // no numbers at all
  const text = line.toLowerCase();
  if (/\b(six|sixer|maximum)\b/.test(text) && d.runsBat !== 6) return false;
  if (/\b(four|boundary)\b/.test(text) && d.runsBat !== 4) return false;
  if (!d.wicket && /\b(out|wicket|bowled|caught|lbw|departs|dismissed)\b/.test(text)) return false;
  if (/\b(century|fifty|hundred|hat-?trick|record|win|wins|won)\b/.test(text)) return false;
  if (/\b(two|three|five|seven|eight|nine|ten)\b/.test(text)) return false;
  if (/\bsingle\b/.test(text) && d.runsBat !== 1) return false;
  if (/\bdot ball\b/.test(text) && (d.runsBat || d.extraType)) return false;
  if (d.wicket && ['caught', 'bowled', 'lbw'].some((how) => how !== d.wicket && new RegExp(`\\b${how}\\b`).test(text))
    && d.wicket !== 'bowled') return false;
  const allowed = [d.batter, d.bowler, d.nonStriker];
  return !ALL_PLAYERS.some((p) => !allowed.includes(p)
    && new RegExp(`\\b${p.split(' ')[1].toLowerCase()}\\b`).test(text));
}

const SYSTEM = `You write cricket commentary. For each ball in the JSON array, write one lively sentence under 20 words.
Use only the facts given. Never write any number or score. Do not invent shot direction, fielders, records or results.
Reply with only a JSON object mapping each seq to its sentence.`;

async function save(matchId, seq, text, source) {
  await db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2',
    [matchId, seq, text, source]);
  bus.publish(matchId, { type: 'commentary', matchId, ballSeq: seq, text, source });
}

// AI calls are batched to stay within free-tier quotas.
async function flush() {
  timer = null;
  const batch = queue.splice(0, 12);
  if (!batch.length) return;
  const facts = batch.map(({ seq, delivery: d }) => ({
    seq, batter: d.batter, bowler: d.bowler, runsOffBat: d.runsBat, extra: d.extraType, wicket: d.wicket,
  }));
  const reply = llm.parseJson(await llm.complete(SYSTEM, JSON.stringify(facts), { timeoutMs: 10000 }));
  for (const { matchId, seq, delivery } of batch) {
    const line = reply?.[seq];
    if (isGrounded(line, delivery)) await save(matchId, seq, line, 'ai').catch((e) => console.error(e.message));
  }
  schedule();
}

function schedule() {
  if (!timer && queue.length) {
    timer = setTimeout(() => flush().catch((e) => console.error('commentary:', e.message)), config.commentaryBatchMs);
    timer.unref();
  }
}

// Every ball is stored with a data-built line. If fans are watching and an AI
// provider is available, the AI line replaces it a few seconds later.
function onBall(matchId, seq, delivery) {
  if (llm.enabled() && hub.viewers(matchId) > 0) {
    queue.push({ matchId, seq, delivery });
    if (queue.length > 24) queue.splice(0, queue.length - 24);
    schedule();
  }
}

module.exports = { onBall, template, isGrounded };
