const http = require('http');
const app = require('./app');
const db = require('./db');
const hub = require('./hub');
const auth = require('./auth');
const config = require('./config');
const simulator = require('./simulator');

async function main() {
  await db.migrate();
  await auth.seedAdmin();
  const server = http.createServer(app);
  hub.attach(server);
  server.listen(config.port, () => console.log(`Krikbuzz Live on :${config.port}`));
  if (process.env.SIMULATOR !== 'off') simulator.start();
  process.on('SIGTERM', async () => {
    await simulator.stop();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error('startup failed:', err.message);
  process.exit(1);
});
