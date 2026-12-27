// Message bus. With REDIS_URL set, events cross server instances through Redis
// pub/sub; without it, they stay in this process.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const config = require('./config');

const local = new EventEmitter();
let publisher = null;
let subscriber = null;
const instanceId = crypto.randomUUID();

if (config.redisUrl) {
  const Redis = require('ioredis');
  publisher = new Redis(config.redisUrl);
  subscriber = new Redis(config.redisUrl);
  for (const c of [publisher, subscriber]) c.on('error', (e) => console.error('redis:', e.message));
  subscriber.subscribe('krikbuzz');
  subscriber.on('message', (_channel, raw) => local.emit('event', JSON.parse(raw)));
}

function publish(matchId, message) {
  const event = { matchId, message };
  if (publisher) publisher.publish('krikbuzz', JSON.stringify(event)).catch((e) => {
    console.error('redis:', e.message);
    local.emit('event', event); // still reach the fans on this server
  });
  else local.emit('event', event);
}

// Only one instance should run the simulator's timer.
async function isLeader(ttlMs) {
  if (!publisher) return true;
  if (await publisher.set('krikbuzz:leader', instanceId, 'PX', ttlMs, 'NX')) return true;
  if ((await publisher.get('krikbuzz:leader')) !== instanceId) return false;
  await publisher.pexpire('krikbuzz:leader', ttlMs);
  return true;
}

async function close() {
  publisher?.disconnect();
  subscriber?.disconnect();
}

module.exports = { publish, isLeader, close, onEvent: (fn) => local.on('event', fn) };
