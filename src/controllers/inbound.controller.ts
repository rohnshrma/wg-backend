import crypto from 'crypto';
import { Request, Response } from 'express';
import env from '../config/env';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { getPagination } from '../utils/helpers';
import InboundLead from '../models/InboundLead';
import IntegrationState from '../models/IntegrationState';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { ingestJustdialSms, isJustdialSender } from '../services/justdialIntake';
import { isGmailConfigured } from '../services/gmailWatcher';
import { PARSER_PENDING } from '../justdial/parsers';

const tokenMatches = (given: string): boolean => {
  const a = Buffer.from(given || '');
  const b = Buffer.from(env.SMS_FORWARDER_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// SMS-forwarder apps name their fields differently; accept the common ones.
const pick = (body: any, keys: string[]): string => {
  for (const k of keys) if (body?.[k] !== undefined && body[k] !== null && body[k] !== '') return String(body[k]);
  return '';
};

const parseTime = (value: string): Date | undefined => {
  if (!value) return undefined;
  const n = Number(value);
  const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(value);
  return Number.isNaN(d.getTime()) || Math.abs(d.getTime() - Date.now()) > 7 * 86400_000 ? undefined : d;
};

/**
 * @desc    Justdial lead SMS, POSTed by the SMS-forwarder app on the phone
 *          holding the WhatsApp-number SIM.
 * @route   POST /api/inbound/sms
 * @access  Shared secret (X-Forwarder-Token header, Bearer token, or a
 *          `token` body field — never the query string, which ends up in logs)
 *
 * Any SMS not from a configured Justdial sender ID is dropped before
 * anything is written: personal SMS on that SIM (OTPs, bank messages) are
 * never stored. The response is 200 either way so the app doesn't retry.
 */
export const receiveSms = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  if (!env.SMS_FORWARDER_TOKEN) {
    res.status(503).json({ success: false, message: 'SMS intake is not configured' });
    return;
  }
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const token = String(req.headers['x-forwarder-token'] || '') || bearer || pick(req.body, ['token']);
  if (!tokenMatches(token)) {
    res.status(401).json({ success: false, message: 'Invalid token' });
    return;
  }

  const sender = pick(req.body, ['from', 'sender', 'phoneNumber', 'number', 'address', 'originatingAddress']).trim();
  const text = pick(req.body, ['message', 'text', 'body', 'content', 'msg', 'sms']).trim();
  const receivedAt = parseTime(pick(req.body, ['receivedAt', 'timestamp', 'sentStamp', 'receivedStamp', 'time', 'date']));

  const settings = await getWhatsAppSettings();
  if (!isJustdialSender(sender, settings.justdialSmsSenders)) {
    await IntegrationState.record('sms', { lastIgnoredAt: new Date() });
    res.status(200).json({ success: true, stored: false });
    return;
  }
  if (!text) {
    res.status(400).json({ success: false, message: 'Empty SMS text' });
    return;
  }

  const result = await ingestJustdialSms({ sender, text, receivedAt });
  await IntegrationState.record('sms', { lastJustdialAt: new Date(), lastStatus: result.status });
  res.status(200).json({ success: true, stored: true, status: result.status });
});

/** @route GET /api/inbound/leads?channel=&parseStatus= — admin */
export const listInboundLeads = asyncHandler(async (req: Request, res: Response) => {
  const { page, limit, skip } = getPagination(req.query.page, req.query.limit, 20);
  const query: Record<string, unknown> = {};
  if (req.query.channel === 'sms' || req.query.channel === 'email') query.channel = req.query.channel;
  if (req.query.parseStatus === 'parsed' || req.query.parseStatus === 'failed') query.parseStatus = req.query.parseStatus;
  const [total, leads] = await Promise.all([
    InboundLead.countDocuments(query),
    InboundLead.find(query).sort({ receivedAt: -1 }).skip(skip).limit(limit).populate('enquiryId', 'name mobile stage'),
  ]);
  sendResponse(res, {
    message: 'Inbound leads',
    data: leads,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

/** @route GET /api/inbound/status — admin */
export const getInboundStatus = asyncHandler(async (_req: Request, res: Response) => {
  const settings = await getWhatsAppSettings();
  const [gmail, sms, failedLast7d] = await Promise.all([
    IntegrationState.read('gmail'),
    IntegrationState.read('sms'),
    InboundLead.countDocuments({ parseStatus: 'failed', createdAt: { $gte: new Date(Date.now() - 7 * 86400_000) } }),
  ]);
  const problems: string[] = [];
  if (!env.SMS_FORWARDER_TOKEN) problems.push('SMS_FORWARDER_TOKEN is not set: the forwarder phone is refused (503)');
  if (!settings.justdialSmsSenders.length) problems.push('No Justdial SMS sender IDs configured: every forwarded SMS is dropped');
  if (!isGmailConfigured()) problems.push('Gmail API credentials are not set: Justdial emails are not being read');
  if (gmail.lastError) problems.push(`Last Gmail error: ${String(gmail.lastError).slice(0, 200)}`);
  problems.push(`Justdial parsers: ${PARSER_PENDING}. Every lead is stored raw and sent to admins as a notification.`);
  sendResponse(res, {
    message: 'Inbound lead capture status',
    data: {
      problems,
      smsForwarderConfigured: !!env.SMS_FORWARDER_TOKEN,
      justdialSmsSenders: settings.justdialSmsSenders,
      gmailConfigured: isGmailConfigured(),
      gmail,
      sms,
      failedParsesLast7Days: failedLast7d,
    },
  });
});
