// WebSocket fan-out. Each message is serialised once and written to every fan.
const { WebSocketServer, WebSocket } = require('ws');
const bus = require('./bus');
const db = require('./db');
const { ballsSince, parseSince } = require('./balls');

const MAX_BUFFERED_BYTES = 1024 * 1024;
const REPLAY_PAGE = 200;
const MAX_BACKLOG = 2000;
const rooms = new Map(); // matchId -> Set of sockets

function send(socket, text) {
  if (socket.readyState !== WebSocket.OPEN) return;
  // A client too slow to keep up is dropped; it reconnects with its last seq.
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return socket.terminate();
  socket.send(text);
}

function deliver(socket, message, text) {
  if (message.type === 'ball') {
    if (message.seq <= socket.lastSeq) return; // already sent during replay
    socket.lastSeq = message.seq;
  }
  send(socket, text);
}

bus.onEvent(({ matchId, message }) => {
  const room = rooms.get(matchId);
  if (!room) return;
  const text = JSON.stringify(message);
  for (const socket of room) {
    if (!socket.backlog) deliver(socket, message, text);
    else if (socket.backlog.length < MAX_BACKLOG) socket.backlog.push([message, text]);
    else socket.terminate();
  }
});

const sendAndWait = (socket, text) => new Promise((resolve) => socket.send(text, () => resolve()));

// History is read in pages and each page is flushed before the next, so a long
// replay never piles up in memory or trips the slow-client limit.
async function replay(socket, matchId, since) {
  let cursor = since;
  for (;;) {
    const page = await ballsSince(matchId, cursor, REPLAY_PAGE);
    if (!page.length || socket.readyState !== WebSocket.OPEN) return;
    cursor = page.at(-1).seq;
    socket.lastSeq = cursor;
    const last = page.pop();
    for (const ball of page) socket.send(JSON.stringify(ball));
    await sendAndWait(socket, JSON.stringify(last));
    if (cursor - since >= REPLAY_PAGE && socket.backlog.length >= MAX_BACKLOG) return;
  }
}

async function onConnection(socket, request) {
  socket.alive = true;
  socket.on('pong', () => { socket.alive = true; });
  socket.on('error', () => socket.terminate());
  try {
    const url = new URL(request.url, 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const param = url.searchParams.get('since');
    const since = param === null || param === '' ? null : parseSince(param);
    if (param && since === null) return socket.close(1008, 'bad since');

    socket.lastSeq = since ?? 0;
    // Live events that arrive while we read history wait in the backlog, so the
    // client always gets missed balls first, in order, then live ones.
    socket.backlog = since === null ? null : [];
    const { rows } = await db.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
    if (!rows.length) return socket.close(1008, 'unknown match');
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    const room = rooms.get(matchId);
    room.add(socket);
    socket.on('close', () => {
      room.delete(socket);
      if (!room.size && rooms.get(matchId) === room) rooms.delete(matchId);
    });

    if (since === null) return;
    await replay(socket, matchId, since);
    const waiting = socket.backlog;
    socket.backlog = null;
    for (const [message, text] of waiting) deliver(socket, message, text);
  } catch (err) {
    console.error('connection failed:', err.message);
    socket.close(1011, 'replay failed');
  }
}

function attach(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  wss.on('connection', onConnection);
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.alive) { socket.terminate(); continue; }
      socket.alive = false;
      socket.ping();
    }
  }, 30000);
  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}

const viewers = (matchId) => rooms.get(matchId)?.size || 0;

module.exports = { attach, viewers };
