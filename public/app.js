const $ = (id) => document.getElementById(id);
const MATCH = 'demo';
const base = `/api/matches/${MATCH}`;
const balls = new Map(); // seq -> list item
let lastSeq = 0;
let socket;
let retry = 0;
let open = null;
let session = null;
try { session = JSON.parse(localStorage.getItem('kb-session')); } catch { /* storage blocked */ }

// All server text is written with textContent, never innerHTML, so chat and
// names cannot inject markup.
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body && { 'content-type': 'application/json' }),
        ...(session && { authorization: `Bearer ${session.token}` }),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('You appear to be offline');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session && !path.includes('/auth/')) setSession(null);
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

/* ---------- scoreboard and ball feed ---------- */
function chipFor(label) {
  const kind = label === 'W' ? ' w' : label === '4' ? ' four' : label === '6' ? ' six' : '';
  return el('span', label, `chip${kind}`);
}

function renderScore(s) {
  if (!s) return;
  $('teams').textContent = `${s.battingTeam} batting vs ${s.bowlingTeam}`;
  $('runs').textContent = `${s.runs}/${s.wickets}`;
  $('overs').textContent = `(${s.overs} ov)`;
  let rates = `Run rate ${s.runRate}`;
  if (s.target) rates += ` · Target ${s.target}`;
  if (s.requiredRate !== null) rates += ` · Required ${s.requiredRate}`;
  if (s.firstInnings) rates += ` · ${s.firstInnings.team} ${s.firstInnings.runs}/${s.firstInnings.wickets}`;
  $('rates').textContent = rates;
  $('batters').textContent = [s.striker && `${s.striker.name}* ${s.striker.runs} (${s.striker.balls})`,
    s.nonStriker && `${s.nonStriker.name} ${s.nonStriker.runs} (${s.nonStriker.balls})`].filter(Boolean).join('  ·  ');
  $('thisOver').replaceChildren(...s.thisOver.map(chipFor));
  $('result').hidden = !s.result;
  $('result').textContent = s.result || '';
}

function label(b) {
  if (b.wicket) return 'W';
  if (b.extraType === 'wide') return 'Wd';
  if (b.extraType === 'noball') return `Nb${b.runsBat || ''}`;
  return String(b.runsBat);
}

function addBall(b) {
  if (b.seq <= lastSeq) return;
  lastSeq = b.seq;
  const item = el('li', undefined, 'ball');
  const text = el('div');
  text.append(el('strong', `Over ${b.over - 1}.${b.ball}`), el('div', b.commentary || `${b.bowler} to ${b.batter}`, 'line'));
  item.append(chipFor(label(b)), text);
  $('balls').prepend(item);
  balls.set(b.seq, item);
  if (balls.size > 60) {
    const [oldest, node] = balls.entries().next().value;
    node.remove();
    balls.delete(oldest);
  }
  $('feedState').hidden = true;
  renderScore(b.score);
  if (b.wicket || b.runsBat >= 4) $('announce').textContent = `${b.wicket ? 'Wicket' : b.runsBat === 6 ? 'Six' : 'Four'}. ${b.score.runs} for ${b.score.wickets}.`;
  if (!$('card').hidden || b.overComplete || b.inningsComplete) loadCard();
  if (b.overComplete || b.inningsComplete) refreshOpen();
}

function connect() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=${MATCH}&since=${lastSeq}`);
  socket = ws;
  ws.onopen = () => { retry = 0; status(true); loadChat(); loadCard(); refreshOpen(); loadBoard(); };
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.type === 'ball') addBall(m);
    else if (m.type === 'commentary') { const n = balls.get(m.ballSeq); if (n) n.querySelector('.line').textContent = m.text; }
    else if (m.type === 'chat') addMessage(m);
    else if (m.type === 'leaderboard') { renderBoard(m.leaderboard); loadMine(); }
    else if (m.type === 'summary') renderSummary(m);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    status(false);
    // Back off with random jitter so thousands of fans do not reconnect at once.
    const delay = Math.min(1000 * 2 ** retry++, 15000) * (0.5 + Math.random() / 2);
    setTimeout(connect, delay);
  };
}

function status(ok) {
  $('conn').textContent = ok ? 'Live' : navigator.onLine ? 'Reconnecting…' : 'Offline';
  $('conn').classList.toggle('ok', ok);
}

function renderSummary(s) {
  const box = $('summary');
  const list = el('ul');
  list.append(...s.highlights.map((h) => el('li', h)));
  box.replaceChildren(el('h2', `Innings ${s.innings} summary`), el('p', s.summary), list);
  box.hidden = false;
}

/* ---------- scorecard (saved by the service worker for offline use) ---------- */
function table(headings, rows) {
  const node = el('table');
  const head = el('tr');
  head.append(...headings.map((h) => { const th = el('th', h); th.scope = 'col'; return th; }));
  node.append(head, ...rows.map((cells) => {
    const tr = el('tr');
    tr.append(...cells.map((c) => el('td', String(c))));
    return tr;
  }));
  return node;
}

async function loadCard() {
  try {
    const { innings, score, result } = await api(`${base}/scorecard`);
    if (!lastSeq && score) renderScore(score);
    $('scorecard').replaceChildren(...innings.map((i) => {
      const box = el('div', undefined, 'card');
      box.append(el('h2', `${i.team} ${i.runs}/${i.wickets} (${i.overs} ov)`),
        table(['Batter', 'R', 'B', '4s', '6s'], i.batting.map((b) => [`${b.name}${b.out ? '' : '*'}`, b.runs, b.balls, b.fours, b.sixes])),
        table(['Bowler', 'O', 'R', 'W'], i.bowling.map((b) => [b.name, b.overs, b.runs, b.wickets])),
        el('p', `Extras ${i.extras}`, 'muted'));
      return box;
    }));
    if (result) $('scorecard').prepend(el('p', result, 'state'));
    $('cardState').hidden = innings.length > 0;
    $('cardState').textContent = 'The match has not started yet.';
  } catch (err) {
    $('cardState').textContent = err.message;
  }
}

/* ---------- predictions ---------- */
async function refreshOpen() {
  try {
    const { matches } = await api('/api/matches');
    open = matches.find((m) => m.id === MATCH).openPrediction;
    $('openOver').textContent = `Predict: innings ${open.innings}, over ${open.over}`;
    loadMine();
  } catch (err) {
    $('predictMsg').textContent = err.message;
  }
}

async function loadMine() {
  if (!session) return $('myPredictions').replaceChildren();
  try {
    const { predictions } = await api(`${base}/predictions/mine`);
    $('myPredictions').replaceChildren(...predictions.slice(0, 5).map((p) =>
      el('li', `Inn ${p.innings} over ${p.over}: ${p.bucket} · ${p.points === null ? 'pending' : `${p.points} pts`}`)));
    const done = open && predictions.some((p) => p.gameNo === open.gameNo && p.innings === open.innings && p.over === open.over);
    document.querySelectorAll('[data-bucket]').forEach((b) => { b.disabled = done; });
  } catch { /* shown on next action */ }
}

document.querySelectorAll('[data-bucket]').forEach((button) => button.addEventListener('click', async () => {
  if (!session) return showAuth();
  if (!open) return;
  try {
    await api(`${base}/predictions`, { innings: open.innings, over: open.over, bucket: button.dataset.bucket });
    $('predictMsg').textContent = `Locked in ${button.dataset.bucket} for over ${open.over}.`;
  } catch (err) {
    $('predictMsg').textContent = err.message;
  }
  refreshOpen();
}));

function renderBoard(rows) {
  $('leaderboard').replaceChildren(...rows.map((r) => el('li', `${r.rank}. ${r.name} · ${r.points} pts (${r.exact}/${r.played} exact)`)));
  $('boardState').hidden = rows.length > 0;
  $('boardState').textContent = 'No scored predictions yet. Be the first.';
}

async function loadBoard() {
  try { renderBoard((await api(`${base}/leaderboard`)).leaderboard); } catch { /* kept until next update */ }
}

/* ---------- chat ---------- */
const seen = new Set();
function addMessage(m) {
  if (seen.has(m.id)) return;
  seen.add(m.id);
  const item = el('li');
  item.append(el('strong', `${m.name}: `), el('span', m.text));
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.append(item);
  if (box.children.length > 100) box.firstChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
  $('chatState').hidden = true;
}

async function loadChat() {
  try {
    const { messages } = await api(`${base}/chat`);
    messages.forEach(addMessage);
    $('chatState').textContent = 'No messages yet. Start the chat.';
    $('chatState').hidden = seen.size > 0;
  } catch (err) {
    $('chatState').textContent = err.message;
  }
}

$('chatForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!session) return showAuth();
  const text = $('chatText').value.trim();
  if (!text) return;
  $('chatMsg').textContent = '';
  try {
    const { message } = await api(`${base}/chat`, { text });
    addMessage(message);
    $('chatText').value = '';
  } catch (err) {
    $('chatMsg').textContent = err.message;
  }
});

/* ---------- ask the match (text and voice) ---------- */
async function askMatch(spoken) {
  if (!session) return showAuth();
  const question = $('question').value.trim();
  if (!question) return;
  const item = el('li');
  const reply = el('div', 'Checking the scorebook…');
  item.append(el('strong', question), reply);
  $('answers').prepend(item);
  $('question').value = '';
  try {
    reply.textContent = (await api(`${base}/ask`, { question })).answer;
  } catch (err) {
    reply.textContent = err.message;
    reply.className = 'error';
  }
  if (spoken && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(reply.textContent));
}
$('askForm').addEventListener('submit', (event) => { event.preventDefault(); askMatch(false); });

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $('mic').hidden = false;
  $('mic').addEventListener('click', () => {
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    let heard = '';
    // Some browsers report a phrase several times as it grows, so keep only the
    // latest text and ask once, after listening has ended.
    rec.onresult = (e) => { heard = e.results[e.results.length - 1][0].transcript; $('question').value = heard; };
    rec.onerror = () => { $('question').placeholder = 'Could not hear you, please type'; };
    rec.onend = () => {
      $('mic').textContent = '🎤';
      $('mic').disabled = false;
      if (heard) askMatch(true);
    };
    $('mic').textContent = '…';
    $('mic').disabled = true;
    try { rec.start(); } catch { rec.onend(); }
  });
}

/* ---------- auth ---------- */
let signingUp = false;
function setSession(next) {
  session = next;
  try {
    if (next) localStorage.setItem('kb-session', JSON.stringify(next));
    else localStorage.removeItem('kb-session');
  } catch { /* storage blocked: session lasts until reload */ }
  if (!next) { $('predictMsg').textContent = ''; $('chatMsg').textContent = ''; $('answers').replaceChildren(); }
  $('authBtn').textContent = next ? `Log out (${next.user.name})` : 'Log in';
  document.querySelectorAll('[data-bucket]').forEach((b) => { b.disabled = false; });
  loadMine();
}
function setMode(signup) {
  signingUp = signup;
  $('authTitle').textContent = signup ? 'Sign up' : 'Log in';
  $('switchAuth').textContent = signup ? 'Have an account? Log in' : 'New here? Sign up';
  $('nameRow').hidden = !signup;
  $('authMsg').textContent = '';
}
function showAuth() { setMode(false); $('authDialog').showModal(); }
$('authBtn').addEventListener('click', () => (session ? setSession(null) : showAuth()));
$('switchAuth').addEventListener('click', () => setMode(!signingUp));
$('closeAuth').addEventListener('click', () => $('authDialog').close());
$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target));
  try {
    setSession(await api(`/api/auth/${signingUp ? 'signup' : 'login'}`, data));
    $('authDialog').close();
    event.target.reset();
  } catch (err) {
    $('authMsg').textContent = err.message;
  }
});

/* ---------- tabs (arrow keys supported) ---------- */
const tabs = [...document.querySelectorAll('[role="tab"]')];
function select(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', on);
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  }
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => { select(tab); if (tab.id === 'tab-card') loadCard(); });
  tab.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    select(next);
    next.focus();
  });
});

/* ---------- start ---------- */
async function start() {
  setSession(session);
  await loadCard();
  try {
    const { matches } = await api('/api/matches');
    const m = matches.find((x) => x.id === MATCH);
    lastSeq = Math.max(0, m.lastSeq - 30);
    renderScore(m.score);
    const { balls: recent } = await api(`${base}/balls?since=${lastSeq}`);
    recent.forEach(addBall);
    if (!recent.length) $('feedState').textContent = 'Waiting for the first ball…';
    if (!navigator.onLine) { $('conn').textContent = 'Offline copy'; }
    refreshOpen();
    renderBoard((await api(`${base}/leaderboard`)).leaderboard);
    const { summaries } = await api(`${base}/summaries`);
    if (summaries[0]) renderSummary(summaries[0]);
  } catch (err) {
    $('feedState').textContent = `${err.message}. Retrying…`;
    status(false);
    setTimeout(start, 3000);
    return;
  }
  connect();
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
