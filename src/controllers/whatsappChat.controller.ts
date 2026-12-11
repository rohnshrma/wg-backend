import { NextFunction, Request, Response } from 'express';
import { unlink } from 'fs/promises';
import os from 'os';
import multer from 'multer';
import mongoose from 'mongoose';
import { z } from 'zod';
import Enquiry, { IEnquiry } from '../models/Enquiry';
import MessageLog from '../models/MessageLog';
import WhatsAppContact, { SERVICE_WINDOW_MS } from '../models/WhatsAppContact';
import WhatsAppTemplate from '../models/WhatsAppTemplate';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import {
  BadGatewayError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '../utils/apiError';
import { formatPhone, sendFreeformText, sendTemplateMessage, WhatsAppSendResult } from '../services/whatsappService';
import { MAX_ATTACHMENT_BYTES, mediaResponseHeaders, openMedia, sendAttachment } from '../services/whatsappMedia';
import { formatEnquiryDate, formatEnquiryDateTime } from '../services/enquiryIntake';
import { TEMPLATE_DEFINITIONS, TemplateParam } from '../whatsapp/templateDefinitions';

/**
 * The staff WhatsApp chat view: one thread per enquiry, built from
 * MessageLog. Same access rule as the rest of the CRM: counsellors see and
 * reply to their own enquiries only, admins to everything.
 */

const scopeToUser = (req: Request): Record<string, unknown> =>
  req.user!.role === 'admin' ? {} : { owner: req.user!._id };

const loadEnquiry = async (req: Request): Promise<IEnquiry> => {
  const id = String(req.params.id);
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Enquiry not found');
  const enquiry = await Enquiry.findOne({ _id: id, ...scopeToUser(req) });
  if (!enquiry) throw new NotFoundError('Enquiry not found');
  return enquiry;
};

const assertCanReply = (req: Request, enquiry: IEnquiry) => {
  if (req.user!.role !== 'admin' && String(enquiry.owner) !== String(req.user!._id)) {
    throw new ForbiddenError('You can only message enquiries assigned to you');
  }
};

/** Every message to or from this enquiry's number, or tagged with the enquiry. */
const threadFilter = (enquiry: IEnquiry) => {
  const waId = formatPhone(enquiry.mobile);
  return { channel: 'whatsapp', $or: [{ enquiryId: enquiry._id }, { from: waId }, { to: waId }] };
};

const windowState = async (enquiry: IEnquiry) => {
  const contact = await WhatsAppContact.findOne({ waId: formatPhone(enquiry.mobile) }).select('lastInboundAt optedOut');
  const last = contact?.lastInboundAt;
  const closesAt = last ? new Date(last.getTime() + SERVICE_WINDOW_MS) : null;
  return {
    open: !!closesAt && closesAt.getTime() > Date.now(),
    closesAt,
    lastInboundAt: last || null,
    optedOut: !!contact?.optedOut || !!enquiry.doNotDisturb,
  };
};

const paramValue = (param: TemplateParam, enquiry: IEnquiry): string => {
  switch (param) {
    case 'name':
      return enquiry.name;
    case 'course':
      return enquiry.course === 'Not decided' ? '' : enquiry.course;
    case 'enquiry_date':
      return formatEnquiryDate(enquiry.sourceDetails?.searchedAt || enquiry.enquiryDate || enquiry.createdAt);
    case 'mobile':
      return enquiry.mobile;
    case 'received':
      return formatEnquiryDateTime(enquiry.createdAt);
  }
};

/** Approved, enquirer-facing templates, with their body and suggested values. */
const templateChoices = async (enquiry: IEnquiry) => {
  const approved = await WhatsAppTemplate.find({ status: 'APPROVED' }).select('name language body').lean();
  return TEMPLATE_DEFINITIONS.filter((d) => !d.internal)
    .map((d) => {
      const t = approved.find((a) => a.name === d.name);
      if (!t) return null;
      return {
        name: d.name,
        body: t.body || d.body,
        params: d.params.map((p) => ({ key: p, suggested: paramValue(p, enquiry) })),
      };
    })
    .filter(Boolean);
};

const failureToError = (result: WhatsAppSendResult): Error => {
  switch (result.reason) {
    case 'dnd':
      return new ConflictError('This enquirer opted out (Do Not Disturb). Nothing can be sent to them.');
    case 'outside_window':
      return new ConflictError('The 24-hour window is closed. Send an approved template instead.');
    case 'template_not_approved':
      return new ConflictError('That template is not approved by Meta yet.');
    case 'disabled':
      return new ServiceUnavailableError('WhatsApp sending is switched off in admin settings.');
    case 'not_configured':
      return new ServiceUnavailableError('WhatsApp is not set up yet.');
    case 'invalid_number':
      return new BadRequestError('This enquiry does not have a valid WhatsApp number.');
    default:
      return new BadGatewayError(`WhatsApp refused the message: ${result.error || 'unknown error'}`);
  }
};

const takeOver = (enquiry: IEnquiry, userId: unknown) =>
  Enquiry.updateOne(
    { _id: enquiry._id },
    { $set: { 'whatsapp.humanTakeover': { active: true, by: userId, at: new Date() } } }
  );

/**
 * @route GET /api/enquiries/whatsapp-inbox?unread=1&search=&limit=
 * Enquiries with WhatsApp activity, latest first.
 */
export const getWhatsAppInbox = asyncHandler(async (req: Request, res: Response) => {
  const { unread, search } = req.query as Record<string, string | undefined>;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const filter: Record<string, unknown> = { ...scopeToUser(req), 'whatsapp.lastMessageAt': { $exists: true } };
  if (unread === '1' || unread === 'true') filter['whatsapp.unread'] = { $gt: 0 };
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 50);
    filter.$or = [{ name: { $regex: safe, $options: 'i' } }, { mobile: { $regex: safe } }];
  }
  const [chats, unreadAgg] = await Promise.all([
    Enquiry.find(filter)
      .sort({ 'whatsapp.lastMessageAt': -1 })
      .limit(limit)
      .select('name mobile course stage source owner doNotDisturb whatsapp')
      .populate('owner', 'name email')
      .lean(),
    Enquiry.aggregate([
      { $match: { ...scopeToUser(req), 'whatsapp.unread': { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: '$whatsapp.unread' }, chats: { $sum: 1 } } },
    ]),
  ]);
  sendResponse(res, { statusCode: 200, message: 'WhatsApp chats', data: {
    chats,
    unreadTotal: unreadAgg[0]?.total || 0,
    unreadChats: unreadAgg[0]?.chats || 0,
  } });
});

/** @route GET /api/enquiries/whatsapp-unread — for the sidebar badge. */
export const getWhatsAppUnread = asyncHandler(async (req: Request, res: Response) => {
  const agg = await Enquiry.aggregate([
    { $match: { ...scopeToUser(req), 'whatsapp.unread': { $gt: 0 } } },
    { $group: { _id: null, total: { $sum: '$whatsapp.unread' }, chats: { $sum: 1 } } },
  ]);
  sendResponse(res, { statusCode: 200, message: 'Unread WhatsApp messages', data: { total: agg[0]?.total || 0, chats: agg[0]?.chats || 0 } });
});

/**
 * @route GET /api/enquiries/:id/whatsapp?before=<ISO>&limit=
 * The thread, newest first, plus the 24-hour window, opt-out state,
 * takeover state and the templates that can be sent.
 */
export const getWhatsAppThread = asyncHandler(async (req: Request, res: Response) => {
  const enquiry = await loadEnquiry(req);
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const before = req.query.before ? new Date(String(req.query.before)) : null;
  if (before && Number.isNaN(before.getTime())) throw new BadRequestError('Invalid "before" date');

  const messages = await MessageLog.find({ ...threadFilter(enquiry), ...(before ? { createdAt: { $lt: before } } : {}) })
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .select('direction preview messageType templateName status deliveryStatus error createdAt sentBy media')
    .populate('sentBy', 'name email')
    .lean();

  const [window, templates] = await Promise.all([windowState(enquiry), templateChoices(enquiry)]);
  await enquiry.populate('whatsapp.humanTakeover.by', 'name email');

  sendResponse(res, { statusCode: 200, message: 'WhatsApp thread', data: {
    enquiry: {
      _id: enquiry._id,
      name: enquiry.name,
      mobile: enquiry.mobile,
      course: enquiry.course,
      stage: enquiry.stage,
      source: enquiry.source,
      doNotDisturb: enquiry.doNotDisturb,
      owner: enquiry.owner,
    },
    messages: messages.slice(0, limit),
    hasMore: messages.length > limit,
    window,
    unread: enquiry.whatsapp?.unread || 0,
    humanTakeover: enquiry.whatsapp?.humanTakeover || { active: false },
    ai: { paused: Boolean(enquiry.whatsapp?.aiPaused), reason: enquiry.whatsapp?.handoffReason },
    templates,
  } });
});

/** @route POST /api/enquiries/:id/whatsapp/read */
export const markWhatsAppRead = asyncHandler(async (req: Request, res: Response) => {
  const enquiry = await loadEnquiry(req);
  await Enquiry.updateOne({ _id: enquiry._id }, { $set: { 'whatsapp.unread': 0, 'whatsapp.lastReadAt': new Date() } });
  sendResponse(res, { statusCode: 200, message: 'Marked as read', data: { unread: 0 } });
});

export const replySchema = z.object({ text: z.string().trim().min(1, 'Message is empty').max(4096) }).strict();

/**
 * @route POST /api/enquiries/:id/whatsapp/reply  { text }
 * Free-form, only inside the 24-hour window. Replying by hand also turns on
 * "human takeover", so automatic replies don't talk over the person.
 */
export const replyOnWhatsApp = asyncHandler(async (req: Request, res: Response) => {
  const { text } = req.body as z.infer<typeof replySchema>;
  const enquiry = await loadEnquiry(req);
  assertCanReply(req, enquiry);
  const window = await windowState(enquiry);
  if (window.optedOut) throw new ConflictError('This enquirer opted out (Do Not Disturb). Nothing can be sent to them.');
  if (!window.open) throw new ConflictError('The 24-hour window is closed. Send an approved template instead.');

  const result = await sendFreeformText(enquiry.mobile, text, { enquiryId: enquiry._id, sentBy: req.user!._id });
  if (!result.ok) throw failureToError(result);
  await takeOver(enquiry, req.user!._id);
  sendResponse(res, { statusCode: 201, message: 'Sent', data: { messageId: result.messageId } });
});

// On disk, not in memory: a few 100 MB files at once would exhaust the server.
// multer picks random file names; sendWhatsAppAttachment always deletes the file.
const upload = multer({ storage: multer.diskStorage({ destination: os.tmpdir() }), limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 5 } }).single('file');

/** Refuses before a large file is uploaded, rather than after. */
export const checkAttachmentAllowed = asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
  const enquiry = await loadEnquiry(req);
  assertCanReply(req, enquiry);
  const window = await windowState(enquiry);
  if (window.optedOut) throw new ConflictError('This enquirer opted out (Do Not Disturb). Nothing can be sent to them.');
  if (!window.open) throw new ConflictError('The 24-hour window is closed. Send an approved template instead.');
  next();
});

/** One file. Clearer size message than the global handler's. */
export const receiveAttachment = (req: Request, res: Response, next: NextFunction) =>
  upload(req, res, (err: unknown) =>
    next(err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE' ? new BadRequestError('Too large: the limit is 100 MB (16 MB for videos, 5 MB for photos).') : err)
  );

/**
 * @route POST /api/enquiries/:id/whatsapp/attachment  (multipart: file, caption?)
 * Same rules as a typed reply: own chats, inside the window, never on DND.
 */
export const sendWhatsAppAttachment = asyncHandler(async (req: Request, res: Response) => {
  try {
    await handleAttachment(req, res);
  } finally {
    if (req.file) await unlink(req.file.path).catch((error) => console.error('[whatsapp] temp file not deleted:', error.message));
  }
});

const handleAttachment = async (req: Request, res: Response) => {
  const enquiry = await loadEnquiry(req);
  assertCanReply(req, enquiry);
  if (!req.file) throw new BadRequestError('Choose a file to send');
  const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim() : '';
  if (caption.length > 1024) throw new BadRequestError('The caption is too long (1024 characters at most)');
  if ((await windowState(enquiry)).optedOut) {
    throw new ConflictError('This enquirer opted out (Do Not Disturb). Nothing can be sent to them.');
  }

  const result = await sendAttachment(
    enquiry.mobile,
    // multer 1.x decodes file names as latin1; they're really UTF-8.
    { originalName: Buffer.from(req.file.originalname, 'latin1').toString('utf8'), path: req.file.path, size: req.file.size },
    caption,
    { enquiryId: enquiry._id, sentBy: req.user!._id }
  );
  if (!result.ok) throw failureToError(result);
  await takeOver(enquiry, req.user!._id);
  sendResponse(res, { statusCode: 201, message: 'Sent', data: { messageId: result.messageId } });
};

/** @route GET /api/enquiries/:id/whatsapp/media/:messageId — a file from this thread. */
export const getWhatsAppMedia = asyncHandler(async (req: Request, res: Response) => {
  const enquiry = await loadEnquiry(req);
  const messageId = String(req.params.messageId);
  const log = mongoose.isValidObjectId(messageId) ? await MessageLog.findOne({ _id: messageId, ...threadFilter(enquiry) }).lean() : null;
  if (!log?.media?.id) throw new NotFoundError('File not found');
  const stream = await openMedia(log.media.id);
  res.set(mediaResponseHeaders(log.media.mimeType, log.media.filename));
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
});

export const templateSendSchema = z
  .object({
    templateName: z.string().min(1).max(100),
    params: z.array(z.string().trim().min(1, 'Fill in every field').max(200)).max(10),
  })
  .strict();

/** @route POST /api/enquiries/:id/whatsapp/template  { templateName, params } */
export const sendWhatsAppTemplate = asyncHandler(async (req: Request, res: Response) => {
  const { templateName, params } = req.body as z.infer<typeof templateSendSchema>;
  const enquiry = await loadEnquiry(req);
  assertCanReply(req, enquiry);
  const def = TEMPLATE_DEFINITIONS.find((d) => d.name === templateName && !d.internal);
  if (!def) throw new BadRequestError('Unknown template');
  // Meta rejects a send whose parameter count differs from the approved template.
  if (params.length !== def.params.length) {
    throw new BadRequestError(`This template needs ${def.params.length} value(s), got ${params.length}`);
  }
  if ((await windowState(enquiry)).optedOut) {
    throw new ConflictError('This enquirer opted out (Do Not Disturb). Nothing can be sent to them.');
  }

  const result = await sendTemplateMessage({
    to: enquiry.mobile,
    templateName,
    bodyParams: params,
    enquiryId: enquiry._id,
    sentBy: req.user!._id,
  });
  if (!result.ok) throw failureToError(result);
  await takeOver(enquiry, req.user!._id);
  sendResponse(res, { statusCode: 201, message: 'Sent', data: { messageId: result.messageId } });
});

export const takeoverSchema = z.object({ active: z.boolean() }).strict();

/**
 * @route PATCH /api/enquiries/:id/whatsapp/takeover  { active }
 * On: automatic replies stay quiet for this chat. Off: hand it back.
 */
export const setWhatsAppTakeover = asyncHandler(async (req: Request, res: Response) => {
  const { active } = req.body as z.infer<typeof takeoverSchema>;
  const enquiry = await loadEnquiry(req);
  assertCanReply(req, enquiry);
  const humanTakeover = active ? { active: true, by: req.user!._id, at: new Date() } : { active: false, at: new Date() };
  await Enquiry.updateOne({ _id: enquiry._id }, { $set: { 'whatsapp.humanTakeover': humanTakeover } });
  sendResponse(res, { statusCode: 200, message: active ? 'You have taken over this chat' : 'Automatic replies are back on', data: { humanTakeover } });
});

// ------------------------------------------------- chats not in the CRM

/**
 * WhatsApp chats from numbers with no enquiry (e.g. a non-Indian number,
 * which never becomes an enquiry). Admin only. Without this they reached the
 * desk number but showed nowhere in the desk.
 */
const UNLINKED_DAYS = 60;
const waIdParam = (req: Request): string => {
  const waId = String(req.params.waId || '').replace(/\D/g, '');
  if (waId.length < 8 || waId.length > 15) throw new NotFoundError('Chat not found');
  return waId;
};

const linkedEnquiryFor = async (waId: string) => {
  const mobile = /^91[6-9]\d{9}$/.test(waId) ? waId.slice(2) : null;
  return mobile ? Enquiry.findOne({ mobile }).select('_id').lean() : null;
};

export const getUnlinkedChats = asyncHandler(async (_req: Request, res: Response) => {
  const since = new Date(Date.now() - UNLINKED_DAYS * 24 * 60 * 60 * 1000);
  const groups = await MessageLog.aggregate([
    { $match: { channel: 'whatsapp', direction: 'inbound', enquiryId: { $exists: false }, createdAt: { $gte: since } } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$from', count: { $sum: 1 }, lastAt: { $first: '$createdAt' }, lastPreview: { $first: '$preview' } } },
    { $sort: { lastAt: -1 } },
    { $limit: 50 },
  ]);
  const waIds = groups.map((g) => String(g._id || '')).filter(Boolean);
  const contacts = await WhatsAppContact.find({ waId: { $in: waIds } }).select('waId profileName lastInboundAt optedOut').lean();
  const byWaId = new Map(contacts.map((c: any) => [c.waId, c]));

  const chats = [];
  for (const g of groups) {
    const waId = String(g._id || '');
    if (!waId || (await linkedEnquiryFor(waId))) continue; // an enquiry exists now: it's in the normal inbox
    const c: any = byWaId.get(waId);
    const last: Date | undefined = c?.lastInboundAt;
    chats.push({
      waId,
      profileName: c?.profileName || null,
      count: g.count,
      lastAt: g.lastAt,
      lastPreview: String(g.lastPreview || '').slice(0, 140),
      windowOpen: !!last && last.getTime() + SERVICE_WINDOW_MS > Date.now(),
      optedOut: !!c?.optedOut,
    });
  }
  sendResponse(res, { statusCode: 200, message: 'Chats not in the CRM', data: { chats } });
});

export const getUnlinkedThread = asyncHandler(async (req: Request, res: Response) => {
  const waId = waIdParam(req);
  const messages = await MessageLog.find({ channel: 'whatsapp', $or: [{ from: waId }, { to: waId }] })
    .sort({ createdAt: -1 })
    .limit(100)
    .select('direction preview status messageType deliveryStatus error createdAt')
    .lean();
  if (messages.length === 0) throw new NotFoundError('Chat not found');
  const contact: any = await WhatsAppContact.findOne({ waId }).select('profileName lastInboundAt optedOut').lean();
  const last: Date | undefined = contact?.lastInboundAt;
  const closesAt = last ? new Date(last.getTime() + SERVICE_WINDOW_MS) : null;
  sendResponse(res, {
    statusCode: 200,
    message: 'Chat',
    data: {
      waId,
      profileName: contact?.profileName || null,
      window: { open: !!closesAt && closesAt.getTime() > Date.now(), closesAt, lastInboundAt: last || null, optedOut: !!contact?.optedOut },
      messages: messages.reverse(),
    },
  });
});

export const replyToUnlinked = asyncHandler(async (req: Request, res: Response) => {
  const waId = waIdParam(req);
  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) throw new BadRequestError(parsed.error.issues[0]?.message || 'Invalid message');
  if (await linkedEnquiryFor(waId)) throw new ConflictError('This number has an enquiry now: reply from its chat in the inbox.');
  // sendFreeformText enforces the 24-hour window, opt-outs and Do Not Disturb.
  const result = await sendFreeformText(waId, parsed.data.text, { sentBy: req.user!._id });
  if (!result.ok) throw failureToError(result);
  sendResponse(res, { statusCode: 201, message: 'Sent', data: { messageId: result.messageId } });
});
