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
  skip: (req) => skipInTests() || req.path.startsWith('/webhooks/'),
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
