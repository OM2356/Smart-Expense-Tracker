import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createUser } from './db.js';
import { HttpError } from '../shared/validate.js';

const deriveKey = promisify(scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const COOKIE = 'session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 32, SCRYPT);
  return `${salt.toString('base64')}:${key.toString('base64')}`;
}

async function passwordMatches(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await deriveKey(password, salt, 32, SCRYPT), key);
}

// Checked when an email is unknown, so the response takes as long as for a real account.
const decoyHash = hashPassword(randomBytes(16).toString('hex'));

function readEmail(value) {
  const email = String(value ?? '').trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Enter a valid email address.');
  }
  return email;
}

function readNewPassword(value) {
  const password = String(value ?? '');
  if (password.length < 10) throw new HttpError(400, 'Use a password of at least 10 characters.');
  if (password.length > 200) throw new HttpError(400, 'Use a password of 200 characters or fewer.');
  return password;
}

// Only a hash is stored, so a leaked database cannot be used to sign in.
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

function readToken(req) {
  const match = /(?:^|;\s*)session=([\w-]+)/.exec(req.headers.cookie ?? '');
  return match && hashToken(match[1]);
}

/** Adds the account routes and returns middleware that requires a signed-in user. */
export function addAuth(app, db, { allowSignups, secureCookies, maxAuthFailures }) {
  const cookie = { httpOnly: true, sameSite: 'lax', secure: secureCookies, path: '/' };
  const router = express.Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: maxAuthFailures,
    skipSuccessfulRequests: true,
    legacyHeaders: false,
    handler: (req, res, next) => next(new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.')),
  });

  const currentUser = (req) => {
    const token = readToken(req);
    return token && db.prepare(`
      SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?
    `).get(token, Date.now());
  };
  const requireUser = (req, res, next) => {
    req.user = currentUser(req);
    if (!req.user) throw new HttpError(401, 'Sign in to continue.');
    next();
  };
  const startSession = (res, userId) => {
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hashToken(token), userId, Date.now() + SESSION_MS);
    res.cookie(COOKIE, token, { ...cookie, maxAge: SESSION_MS });
  };
  const confirmPassword = async (req) => {
    if (!await passwordMatches(String(req.body.password ?? '').slice(0, 200), req.user.password_hash)) {
      throw new HttpError(403, 'That password is not correct.');
    }
  };

  router.get('/session', (req, res) => {
    const user = currentUser(req);
    res.json({ signedIn: Boolean(user), allowSignups });
  });

  router.post('/register', limiter, async (req, res) => {
    if (!allowSignups) throw new HttpError(403, 'New accounts are closed on this site.');
    const email = readEmail(req.body.email);
    const hash = await hashPassword(readNewPassword(req.body.password));
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'There is already an account with that email. Sign in instead.');
    }
    startSession(res, createUser(db, email, hash));
    res.status(201).json({ email });
  });

  router.post('/login', limiter, async (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(req.body.email ?? '').trim());
    const matches = await passwordMatches(String(req.body.password ?? '').slice(0, 200), user?.password_hash ?? await decoyHash);
    if (!user || !matches) throw new HttpError(400, 'The email or password is not correct.');
    startSession(res, user.id);
    res.json({ email: user.email });
  });

  router.post('/logout', (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(readToken(req) ?? '');
    res.clearCookie(COOKIE, cookie).status(204).end();
  });

  router.put('/password', limiter, requireUser, async (req, res) => {
    await confirmPassword(req);
    const hash = await hashPassword(readNewPassword(req.body.newPassword));
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.user.id);
    // Signs out every other device.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user.id);
    startSession(res, req.user.id);
    res.status(204).end();
  });

  router.delete('/account', limiter, requireUser, async (req, res) => {
    await confirmPassword(req);
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
    res.clearCookie(COOKIE, cookie).status(204).end();
  });

  app.use('/api', router);
  return requireUser;
}
