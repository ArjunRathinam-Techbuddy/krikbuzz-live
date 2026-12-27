const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const config = require('./config');
const { HttpError } = require('./errors');

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
const tokenFor = (u) => jwt.sign({ sub: String(u.id) }, config.jwtSecret, { expiresIn: '7d' });
const session = (u) => ({ token: tokenFor(u), user: publicUser(u) });

async function signup({ email, password, name } = {}) {
  if (typeof email !== 'string' || typeof name !== 'string') throw new HttpError(400, 'Email and name must be text');
  email = email.trim().toLowerCase();
  name = name.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new HttpError(400, 'Enter a valid email');
  if (typeof password !== 'string' || password.length < 6 || password.length > 72) {
    throw new HttpError(400, 'Password must be 6 to 72 characters');
  }
  if (!name || name.length > 40) throw new HttpError(400, 'Name must be 1 to 40 characters');
  // Display names are shown to everyone, so they get the same word filter as chat.
  if (require('./moderation').localCheck(name)) throw new HttpError(422, 'Please choose a different name');
  const hash = await bcrypt.hash(password, 10);
  // The role is never read from the request: everyone who signs up is a fan.
  const { rows } = await db.query(
    'INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING *',
    [email, name, hash]
  );
  if (!rows[0]) throw new HttpError(409, 'That email is already registered');
  return session(rows[0]);
}

async function login({ email, password } = {}) {
  const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [String(email || '').trim().toLowerCase()]);
  const ok = rows[0] && typeof password === 'string' && (await bcrypt.compare(password, rows[0].password_hash));
  if (!ok) throw new HttpError(401, 'Wrong email or password');
  return session(rows[0]);
}

// Express middleware. The role is read from the database on every request.
const requireAuth = (role) => async (req, _res, next) => {
  try {
    const token = (req.headers.authorization || '').match(/^Bearer (.+)$/)?.[1];
    if (!token) throw new HttpError(401, 'Log in first');
    let payload;
    try { payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }); }
    catch { throw new HttpError(401, 'Your session is invalid or expired'); }
    const id = Number(payload.sub);
    if (!Number.isInteger(id)) throw new HttpError(401, 'Your session is invalid or expired');
    const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!rows[0]) throw new HttpError(401, 'Account not found');
    if (role && rows[0].role !== role) throw new HttpError(403, 'Admins only');
    req.user = publicUser(rows[0]);
    next();
  } catch (err) {
    next(err);
  }
};

async function seedAdmin() {
  if (!config.adminPassword) return;
  const hash = await bcrypt.hash(config.adminPassword, 10);
  await db.query(
    `INSERT INTO users (email, name, password_hash, role) VALUES ($1,'Admin',$2,'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = $2, role = 'admin'`,
    [config.adminEmail.toLowerCase(), hash]
  );
}

module.exports = { signup, login, requireAuth, seedAdmin };
