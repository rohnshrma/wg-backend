import crypto from 'crypto';
import rateLimit from 'express-rate-limit';

// The limiters count per-IP across a 15-minute window, but a whole Jest run
// hits them from a single loopback address — the suite would trip `authLimiter`
// (10 logins) partway through and every later request would fail as
// unauthenticated. Skipping under NODE_ENV=test keeps the limits fully active
// in development and production, where they actually matter.
const skipInTests = () => process.env.NODE_ENV === 'test';

// General API rate limiter. Provider webhooks are exempt: they're verified
// by HMAC signature instead, and WhatsApp alone sends up to three receipts
// (sent/delivered/read) per message from a handful of Meta IPs, which would
// exhaust 100/15min on an ordinary day and make Meta drop events.
export const apiLimiter = rateLimit({
  skip: (req) => skipInTests() || req.path.startsWith('/webhooks/') || isChatPoll(req),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: {
    success: false,
    message: 'Too many requests, please try again after 15 minutes',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Auth rate limiter (stricter)
export const authLimiter = rateLimit({
  skip: skipInTests,
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // limit each IP to 10 login/register attempts
  message: {
    success: false,
    message: 'Too many authentication attempts, please try again after 15 minutes',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Inquiry rate limiter. A single visitor can legitimately trip the popup,
// the sticky call-back CTA, and a course page's own form in one browsing
// session, and this endpoint is also shared by every campus/office/school
// behind one NAT'd IP — 5/hour was tight enough to silently swallow real
// enquiries, so this stays well above normal traffic while still blocking bots.
export const inquiryLimiter = rateLimit({
  skip: skipInTests,
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 30, // limit each IP to 30 inquiries per hour
  message: {
    success: false,
    message: 'Too many inquiries submitted, please try again later',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Staff chat polling (the WhatsApp chat view, its unread badge and the
// notification badge). An open chat polls every few seconds, which would
// exhaust `apiLimiter`'s 100 per 15 minutes in minutes and lock the person
// out of everything, login included. These read-only GETs get their own,
// larger budget, counted per logged-in session (auth cookie) so colleagues
// behind one office IP don't share it.
const CHAT_POLL_PATHS = [
  /^\/enquiries\/whatsapp-(inbox|unread)$/,
  /^\/enquiries\/[0-9a-fA-F]{24}\/whatsapp$/,
  /^\/enquiries\/[0-9a-fA-F]{24}\/whatsapp\/media\/[0-9a-fA-F]{24}$/, // photos in an open chat
  /^\/notifications$/,
];
export const isChatPoll = (req: { method: string; path: string }) =>
  req.method === 'GET' && CHAT_POLL_PATHS.some((re) => re.test(req.path));

export const chatPollLimiter = rateLimit({
  skip: (req) => skipInTests() || !isChatPoll(req),
  windowMs: 15 * 60 * 1000,
  max: 600, // ~40/min: a chat open all day stays well under this
  keyGenerator: (req) => {
    const token: string | undefined = req.cookies?.token;
    return token ? `session:${crypto.createHash('sha256').update(token).digest('hex')}` : `ip:${req.ip}`;
  },
  message: { success: false, message: 'Too many requests, please try again in a few minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});
