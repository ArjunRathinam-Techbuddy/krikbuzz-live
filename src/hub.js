// WebSocket fan-out. Each message is serialised once and written to every fan.
const { WebSocketServer, WebSocket } = require('ws');
const bus = require('./bus');
const { ballsSince } = require('./balls');

const MAX_BUFFERED_BYTES = 1024 * 1024;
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
    if (socket.backlog) socket.backlog.push([message, text]);
    else deliver(socket, message, text);
  }
});

async function onConnection(socket, request) {
  const url = new URL(request.url, 'http://localhost');
  const matchId = url.searchParams.get('matchId') || 'demo';
  const sinceParam = url.searchParams.get('since');
  const since = sinceParam === null || sinceParam === '' ? null : Number(sinceParam);
  if (since !== null && (!Number.isInteger(since) || since < 0)) return socket.close(1008, 'bad since');

  socket.alive = true;
  socket.on('pong', () => { socket.alive = true; });
  socket.on('error', () => socket.terminate());
  socket.lastSeq = since ?? 0;
  // Live events that arrive while we read history wait in the backlog, so the
  // client always gets missed balls first, in order, then live ones.
  socket.backlog = since === null ? null : [];
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  rooms.get(matchId).add(socket);
  socket.on('close', () => rooms.get(matchId)?.delete(socket));

  if (since === null) return;
  try {
    for (const ball of await ballsSince(matchId, since)) deliver(socket, ball, JSON.stringify(ball));
    for (const [message, text] of socket.backlog) deliver(socket, message, text);
    socket.backlog = null;
  } catch (err) {
    console.error('replay failed:', err.message);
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
