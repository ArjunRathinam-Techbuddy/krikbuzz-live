// Pure cricket rules: no database, no network. Easy to unit test.
const TEAMS = [
  {
    name: 'Chennai Chargers',
    players: ['R. Anand', 'K. Selvam', 'V. Raghav', 'S. Iqbal', 'M. Joseph', 'D. Karthi',
      'P. Nair', 'A. Verma', 'T. Murugan', 'J. Dsouza', 'N. Prakash'],
  },
  {
    name: 'Mumbai Mariners',
    players: ['H. Desai', 'Y. Kulkarni', 'F. Sheikh', 'O. Fernandes', 'B. Patil', 'G. Rane',
      'C. Mehta', 'L. Gupta', 'U. Sawant', 'E. Mistry', 'Z. Khan'],
  },
];
const MAX_OVERS = 20;
const MAX_WICKETS = 10;
const BUCKETS = ['0-5', '6-10', '11+'];

const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

// 10 points for the right bucket, 3 for the neighbouring one, otherwise 0.
function pointsFor(predicted, actual) {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
}

const oversText = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
const runRate = (runs, legalBalls) => (legalBalls ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0);

function newInnings(number) {
  return {
    number, team: TEAMS[number - 1].name, bowlingTeam: TEAMS[2 - number].name,
    runs: 0, wickets: 0, legalBalls: 0, extras: 0, overRuns: 0, thisOver: [], overs: [],
    striker: 0, nonStriker: 1, nextBatter: 2, batters: {}, bowlers: {}, lastWicket: null, done: false,
  };
}

const newGame = (gameNo) => ({ gameNo, innings: [newInnings(1)], result: null });

const batterNames = (inn) => TEAMS[inn.number - 1].players;
// The last five players of the fielding side share the bowling, one over each.
const bowlerFor = (inn) => TEAMS[2 - inn.number].players[6 + (Math.floor(inn.legalBalls / 6) % 5)];

function randomOutcome(random = Math.random) {
  const r = random();
  if (r < 0.03) return { extraType: 'wide', runsBat: 0 };
  if (r < 0.045) return { extraType: 'noball', runsBat: random() < 0.3 ? 4 : 1 };
  if (r < 0.085) return { wicket: random() < 0.55 ? 'caught' : random() < 0.6 ? 'bowled' : 'lbw', runsBat: 0 };
  const runs = [[0.36, 0], [0.72, 1], [0.8, 2], [0.81, 3], [0.93, 4], [1, 6]];
  const x = random();
  return { runsBat: runs.find(([limit]) => x <= limit)[1] };
}

// Takes the game before a delivery and one outcome, returns the game after it.
function applyBall(previous, outcome) {
  let game = previous ? structuredClone(previous) : newGame(1);
  if (game.result) game = newGame(game.gameNo + 1);
  if (game.innings.at(-1).done) game.innings.push(newInnings(2));
  const inn = game.innings.at(-1);

  const names = batterNames(inn);
  const batter = names[inn.striker];
  const nonStriker = names[inn.nonStriker];
  const bowler = bowlerFor(inn);
  const extraType = outcome.extraType || null;
  const wicket = outcome.wicket || null;
  const legal = extraType !== 'wide' && extraType !== 'noball';
  const runsBat = outcome.runsBat || 0;
  const extraRuns = extraType ? 1 : 0;
  const total = runsBat + extraRuns;
  const overNo = Math.floor(inn.legalBalls / 6) + 1;
  const ballInOver = (inn.legalBalls % 6) + 1;

  const bat = (inn.batters[batter] ||= { runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
  const bowl = (inn.bowlers[bowler] ||= { runs: 0, balls: 0, wickets: 0 });
  inn.batters[nonStriker] ||= { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
  bat.runs += runsBat;
  if (extraType !== 'wide') bat.balls += 1;
  if (runsBat === 4) bat.fours += 1;
  if (runsBat === 6) bat.sixes += 1;
  bowl.runs += total;
  inn.runs += total;
  inn.extras += extraRuns;
  inn.overRuns += total;
  if (legal) { inn.legalBalls += 1; bowl.balls += 1; }
  inn.thisOver.push(wicket ? 'W' : extraType === 'wide' ? 'Wd' : extraType === 'noball' ? `Nb${runsBat || ''}` : String(runsBat));

  if (wicket) {
    bat.out = true;
    bowl.wickets += 1;
    inn.wickets += 1;
    inn.lastWicket = { player: batter, how: wicket, bowler, score: inn.runs };
    if (inn.wickets < MAX_WICKETS) inn.striker = inn.nextBatter++;
  } else if (runsBat % 2 === 1) {
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
  }

  const target = inn.number === 2 ? game.innings[0].runs + 1 : null;
  const chased = target !== null && inn.runs >= target;
  inn.done = chased || inn.wickets >= MAX_WICKETS || inn.legalBalls >= MAX_OVERS * 6;
  const overComplete = inn.done || (legal && inn.legalBalls % 6 === 0);

  const delivery = {
    innings: inn.number, over: overNo, ball: ballInOver, batter, nonStriker, bowler,
    runsBat, extraType, extraRuns, runs: total, legal, wicket, playerOut: wicket ? batter : null,
    overComplete, overRuns: inn.overRuns, inningsComplete: inn.done,
  };

  const thisOver = [...inn.thisOver];
  if (overComplete) {
    inn.overs.push({ over: overNo, runs: inn.overRuns, bowler });
    inn.overRuns = 0;
    inn.thisOver = [];
    if (!inn.done) [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
  }

  if (inn.done && inn.number === 2) {
    const first = game.innings[0].runs;
    game.result = chased
      ? `${inn.team} won by ${MAX_WICKETS - inn.wickets} wickets`
      : inn.runs === first ? 'Match tied' : `${game.innings[0].team} won by ${first - inn.runs} runs`;
  }
  return { game, delivery, score: scoreboard(game, thisOver) };
}

// The compact scoreboard sent with every ball.
function scoreboard(game, thisOver) {
  const inn = game.innings.at(-1);
  const names = batterNames(inn);
  const target = inn.number === 2 ? game.innings[0].runs + 1 : null;
  const ballsLeft = MAX_OVERS * 6 - inn.legalBalls;
  const card = (i) => names[i] && !inn.batters[names[i]]?.out && { name: names[i], ...(inn.batters[names[i]] || { runs: 0, balls: 0 }) };
  return {
    gameNo: game.gameNo, innings: inn.number, battingTeam: inn.team, bowlingTeam: inn.bowlingTeam,
    runs: inn.runs, wickets: inn.wickets, overs: oversText(inn.legalBalls), runRate: runRate(inn.runs, inn.legalBalls),
    target,
    requiredRate: target && ballsLeft && !game.result
      ? Number((((target - inn.runs) * 6) / ballsLeft).toFixed(2)) : null,
    striker: card(inn.striker) || null, nonStriker: card(inn.nonStriker) || null,
    thisOver: thisOver ?? inn.thisOver, firstInnings: inn.number === 2
      ? { team: game.innings[0].team, runs: game.innings[0].runs, wickets: game.innings[0].wickets } : null,
    result: game.result,
  };
}

// Which over can fans still predict? Always the first one that has not started.
function openOver(lastBall) {
  if (!lastBall) return { gameNo: 1, innings: 1, over: 1 };
  const { game_no: gameNo, innings, over_no: over, data } = lastBall;
  if (data.inningsComplete || over >= MAX_OVERS) {
    return innings === 1 ? { gameNo, innings: 2, over: 1 } : { gameNo: gameNo + 1, innings: 1, over: 1 };
  }
  return { gameNo, innings, over: over + 1 };
}

module.exports = {
  TEAMS, BUCKETS, bucketFor, pointsFor, oversText, runRate, newGame, applyBall, randomOutcome, openOver,
};
