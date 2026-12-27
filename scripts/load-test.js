// Usage: npm run loadtest -- https://your-app.onrender.com 50 30
// Opens N sockets and checks every client gets every ball, and how far apart.
const WebSocket = require('ws');

const url = (process.argv[2] || 'http://localhost:3000').replace(/^http/, 'ws').replace(/\/$/, '');
const clients = Number(process.argv[3] || 50);
const seconds = Number(process.argv[4] || 30);
const seen = new Map(); // seq -> arrival times
const perClient = Array.from({ length: clients }, () => []);
const ages = [];
let failures = 0;

const sockets = perClient.map((seqs) => {
  const ws = new WebSocket(`${url}/ws?matchId=demo`);
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type !== 'ball') return;
    seqs.push(m.seq);
    if (!seen.has(m.seq)) seen.set(m.seq, []);
    seen.get(m.seq).push(Date.now());
    ages.push(Date.now() - Date.parse(m.at));
  });
  ws.on('error', () => { failures += 1; });
  return ws;
});

setTimeout(() => {
  sockets.forEach((s) => s.terminate());
  // Ignore the first and last ball: clients may still be connecting or closing.
  const complete = [...seen.keys()].sort((a, b) => a - b).slice(1, -1);
  const missed = complete.filter((seq) => seen.get(seq).length !== clients).length;
  const spread = Math.max(0, ...complete.map((seq) => Math.max(...seen.get(seq)) - Math.min(...seen.get(seq))));
  const ordered = perClient.every((s) => s.every((seq, i) => i === 0 || seq === s[i - 1] + 1));
  ages.sort((a, b) => a - b);
  console.log({
    clients, failures, ballsChecked: complete.length, ballsMissedByAnyClient: missed, allInOrder: ordered,
    maxSpreadBetweenClientsMs: spread,
    p95AgeMs_needsSyncedClocks: ages[Math.floor(ages.length * 0.95)],
  });
  process.exit(failures || missed || spread > 1000 || !ordered || !complete.length ? 1 : 0);
}, seconds * 1000);
