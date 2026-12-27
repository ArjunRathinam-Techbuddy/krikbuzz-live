const env = process.env;
const production = env.NODE_ENV === 'production';
if (production && (!env.JWT_SECRET || env.JWT_SECRET === 'change-me')) throw new Error('JWT_SECRET is required in production');

module.exports = {
  port: Number(env.PORT || 3000),
  databaseUrl: env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/krikbuzz',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret',
  redisUrl: env.REDIS_URL || '',
  ballIntervalMs: Number(env.BALL_INTERVAL_MS || 2500),
  retainBalls: Number(env.RETAIN_BALLS || 20000),
  adminEmail: env.ADMIN_EMAIL || 'admin@krikbuzz.test',
  adminPassword: env.ADMIN_PASSWORD || (production ? '' : 'Admin@12345'),
  geminiKey: env.GEMINI_API_KEY || '',
  geminiModel: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  groqKey: env.GROQ_API_KEY || '',
  groqModel: env.GROQ_MODEL || 'openai/gpt-oss-20b',
  commentaryBatchMs: Number(env.COMMENTARY_BATCH_MS || 8000),
};
