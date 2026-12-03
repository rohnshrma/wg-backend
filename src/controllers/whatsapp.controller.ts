import crypto from 'crypto';
import { Request, Response } from 'express';
import { z } from 'zod';
import env from '../config/env';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { BadRequestError, ServiceUnavailableError } from '../utils/apiError';
import WhatsAppTemplate from '../models/WhatsAppTemplate';
import WhatsAppSettings, { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { processWhatsAppWebhook } from '../services/whatsappInbound';
import { seedTemplates, submitTemplate, syncTemplates } from '../services/whatsappTemplateService';
import { getWhatsAppHealth } from '../services/whatsappAccountService';
import { sendTemplateMessage } from '../services/whatsappService';

// ------------------------------------------------------------ webhook

/**
 * @desc    Meta's webhook verification handshake.
 * @route   GET /api/webhooks/whatsapp
 * @access  Public (checked against WHATSAPP_VERIFY_TOKEN)
 */
export const verifyWhatsAppWebhook = (req: Request, res: Response): void => {
  if (!env.WHATSAPP_VERIFY_TOKEN) {
    res.status(503).json({ success: false, message: 'WhatsApp webhook is not configured' });
    return;
  }
  // Read from the raw URL, not req.query: express-mongo-sanitize (mounted
  // app-wide) deletes every query key containing a '.', which removes all
  // three of Meta's hub.* parameters before they reach this handler.
  const params = new URLSearchParams(req.originalUrl.split('?')[1] || '');
  const mode = params.get('hub.mode');
  const token = params.get('hub.verify_token') || '';
  const challenge = params.get('hub.challenge') || '';
  const expected = Buffer.from(env.WHATSAPP_VERIFY_TOKEN);
  const given = Buffer.from(token);
  if (mode === 'subscribe' && given.length === expected.length && crypto.timingSafeEqual(given, expected)) {
    // Meta's challenge is numeric; refusing anything else keeps this from
    // reflecting arbitrary text back to a caller.
    if (!/^\d{1,64}$/.test(challenge)) {
      res.status(400).json({ success: false, message: 'Invalid challenge' });
      return;
    }
    res.status(200).type('text/plain').send(challenge);
    return;
  }
  res.status(403).json({ success: false, message: 'Verification failed' });
};

export const isValidMetaSignature = (rawBody: Buffer, header: string | undefined, secret: string): boolean => {
  if (!header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
  const given = Buffer.from(header.slice('sha256='.length));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};

/**
 * @desc    Incoming messages, delivery/read receipts and template status
 *          changes from Meta.
 * @route   POST /api/webhooks/whatsapp
 * @access  Public (verified via X-Hub-Signature-256, not auth middleware)
 */
export const handleWhatsAppWebhook = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  if (!env.WHATSAPP_APP_SECRET) {
    res.status(503).json({ success: false, message: 'WhatsApp webhook is not configured' });
    return;
  }
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!rawBody || !isValidMetaSignature(rawBody, req.headers['x-hub-signature-256'] as string, env.WHATSAPP_APP_SECRET)) {
    res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    return;
  }
  try {
    await processWhatsAppWebhook(req.body);
  } catch (error) {
    // Non-2xx makes Meta retry; per-message dedupe keeps retries safe.
    console.error('[whatsapp webhook] processing failed, Meta will retry:', error);
    res.status(500).json({ success: false, message: 'Webhook processing failed' });
    return;
  }
  res.status(200).json({ success: true });
});

// -------------------------------------------------------------- admin

/** @route GET /api/whatsapp/status — admin */
export const getStatus = asyncHandler(async (_req: Request, res: Response) => {
  sendResponse(res, { message: 'WhatsApp status', data: await getWhatsAppHealth() });
});

/** @route GET /api/whatsapp/settings — admin */
export const getSettings = asyncHandler(async (_req: Request, res: Response) => {
  sendResponse(res, { message: 'WhatsApp settings', data: await getWhatsAppSettings() });
});

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    phoneNumberId: z.string().trim().regex(/^\d*$/, 'Digits only'),
    businessAccountId: z.string().trim().regex(/^\d*$/, 'Digits only'),
    displayNumber: z.string().trim().max(30),
    adminAlertNumbers: z.array(z.string().trim().regex(/^\d{11,15}$/, 'Digits with country code, e.g. 918766367815')).max(10),
    templateLanguage: z.string().trim().min(2).max(10),
    autoFirstContact: z.boolean(),
    justdialSmsSenders: z.array(z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9-]+$/, 'Sender IDs are letters, digits and dashes')).max(10),
    justdialCategoryMap: z
      .array(z.object({ category: z.string().trim().min(2).max(200), course: z.string().trim().min(1).max(120) }).strict())
      .max(50),
  })
  .partial()
  .strict();

/** @route PUT /api/whatsapp/settings — admin */
export const updateSettings = asyncHandler(async (req: Request, res: Response) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) throw new BadRequestError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  await getWhatsAppSettings();
  const settings = await WhatsAppSettings.findOneAndUpdate(
    { key: 'default' },
    { $set: { ...parsed.data, updatedBy: (req as any).user?._id } },
    { new: true, runValidators: true }
  );
  sendResponse(res, { message: 'WhatsApp settings updated', data: settings });
});

/** @route GET /api/whatsapp/templates — admin. Seeds any missing definitions first. */
export const listTemplates = asyncHandler(async (_req: Request, res: Response) => {
  await seedTemplates();
  sendResponse(res, { message: 'WhatsApp templates', data: await WhatsAppTemplate.find().sort({ name: 1 }) });
});

/** @route POST /api/whatsapp/templates/:name/submit — admin */
export const submitTemplateHandler = asyncHandler(async (req: Request, res: Response) => {
  await seedTemplates();
  sendResponse(res, { message: 'Template submitted to Meta for review', data: await submitTemplate(String(req.params.name)) });
});

/** @route POST /api/whatsapp/templates/sync — admin */
export const syncTemplatesHandler = asyncHandler(async (_req: Request, res: Response) => {
  await seedTemplates();
  sendResponse(res, { message: 'Template statuses synced from Meta', data: await syncTemplates() });
});

const testSendSchema = z
  .object({
    to: z.string().trim().regex(/^\+?[\d\s-]{10,18}$/, 'Phone number'),
    params: z.array(z.string().max(200)).max(5).default([]),
  })
  .strict();

/**
 * Sends one approved template to a staff member's own phone, to check what
 * it looks like before go-live. Goes through the normal send path (DND,
 * master switch, MessageLog).
 * @route POST /api/whatsapp/templates/:name/test — admin
 */
export const testSendTemplate = asyncHandler(async (req: Request, res: Response) => {
  const parsed = testSendSchema.safeParse(req.body);
  if (!parsed.success) throw new BadRequestError(parsed.error.issues.map((i) => i.message).join('; '));
  const result = await sendTemplateMessage({ to: parsed.data.to, templateName: String(req.params.name), bodyParams: parsed.data.params });
  if (!result.ok && result.reason === 'not_configured') throw new ServiceUnavailableError('WhatsApp is not configured');
  sendResponse(res, {
    statusCode: result.ok ? 200 : 422,
    success: result.ok,
    message: result.ok ? 'Test message sent' : `Not sent: ${result.reason}`,
    data: result,
  });
});
