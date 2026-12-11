import Enquiry, { IEnquiry } from '../models/Enquiry';
import MessageLog, { DeliveryStatus, IMessageLog } from '../models/MessageLog';
import Notification from '../models/Notification';
import WhatsAppContact from '../models/WhatsAppContact';
import { getWhatsAppRuntime } from '../config/whatsapp';
import { notifyAdmins } from '../utils/notifyAdmins';
import { indianMobileFromWaId } from '../utils/doNotDisturb';
import { applyTemplateWebhook } from './whatsappTemplateService';
import { OPT_OUT_BUTTONS } from '../whatsapp/templateDefinitions';
import { recordChatActivity } from './whatsappChatState';
import { inboundMedia } from './whatsappMedia';
import User from '../models/User';
import { pushWhatsAppMessage } from './pushService';

/**
 * Everything in a WhatsApp webhook is untrusted data typed by a stranger.
 * Nothing in here interprets message text as an instruction; the only
 * decision made from content is the opt-out check, which can only ever
 * *reduce* what we send.
 */

export interface InboundWhatsAppMessage {
  log: IMessageLog;
  waId: string;
  mobile: string; // 10-digit Indian mobile, or "" for a non-Indian number
  profileName?: string;
  text: string;
  messageType: string;
  buttonText?: string;
  enquiry: IEnquiry | null;
  optedOut: boolean;
}

type InboundHandler = (msg: InboundWhatsAppMessage) => Promise<void>;
const inboundHandlers: InboundHandler[] = [];

/**
 * Lets later milestones (enquiry creation for WhatsApp-initiated chats, the
 * AI agent, follow-up cancellation) react to inbound messages without
 * touching webhook plumbing. Handlers run after the message is stored.
 */
export const onInboundWhatsApp = (handler: InboundHandler): void => {
  inboundHandlers.push(handler);
};
export const clearInboundHandlers = (): void => {
  inboundHandlers.length = 0;
};

// ---------------------------------------------------------------- opt-out

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// The whole message equals one of these.
const OPT_OUT_EXACT = new Set(
  [
    'stop',
    'stop all',
    'unsubscribe',
    'not interested',
    'not intrested',
    'no interest',
    'no thanks',
    'no thank you',
    'nahi chahiye',
    'interested nahi',
    'interest nahi hai',
    'नहीं चाहिए',
    'बंद करो',
    'रुको',
  ].map(normalise)
);
// Phrases that are unambiguous wherever they appear in the message.
const OPT_OUT_CONTAINS = [
  'stop messaging',
  'stop sending',
  'stop texting',
  'stop contacting',
  'do not message',
  "don't message",
  'dont message',
  'do not contact',
  "don't contact",
  'dont contact',
  'mat bhejo',
  'message mat karo',
  'msg mat karo',
  'band karo',
  'मैसेज मत',
  'मत भेजो',
].map(normalise);

/**
 * True if this message asks us to stop. Deliberately conservative about
 * partial matches ("not interested in Java, want Python" is a course
 * preference, not an opt-out), but any explicit stop request wins.
 */
export const isOptOutMessage = (text: string, buttonText?: string): boolean => {
  if (buttonText && OPT_OUT_BUTTONS.some((b) => normalise(b) === normalise(buttonText))) return true;
  const t = normalise(text || '');
  if (!t) return false;
  if (OPT_OUT_EXACT.has(t)) return true;
  if (/^(stop|unsubscribe)\b/.test(t)) return true;
  return OPT_OUT_CONTAINS.some((phrase) => t.includes(phrase));
};

/**
 * Turns on Do Not Disturb for a number: the WhatsApp contact is opted out
 * and every enquiry on that mobile is marked DND. Both are enforced in the
 * low-level senders, so nothing (WhatsApp or email) goes out again. No
 * confirmation message is sent either: "nothing further, ever".
 */
export const applyOptOut = async (waId: string, reason: string): Promise<void> => {
  // Only an Indian number can match an Enquiry; a foreign one opts out its
  // own WhatsApp contact only (its last 10 digits may be someone else's mobile).
  const digits = String(waId || '').replace(/\D/g, '');
  if (!digits) return;
  const mobile = indianMobileFromWaId(digits);
  const now = new Date();
  await WhatsAppContact.updateOne(
    { waId: digits },
    { $set: { optedOut: true, optedOutAt: now, optOutReason: reason, mobile: mobile || digits } },
    { upsert: true }
  );
  const result = mobile
    ? await Enquiry.updateMany(
        { mobile, doNotDisturb: { $ne: true } },
        { $set: { doNotDisturb: true, doNotDisturbAt: now, doNotDisturbReason: reason } }
      )
    : { modifiedCount: 0 };
  notifyAdmins(
    'WhatsApp opt-out 🔕',
    `…${digits.slice(-4)} asked not to be contacted (${reason}). Do Not Disturb is now on${
      result.modifiedCount ? ` for ${result.modifiedCount} enquir${result.modifiedCount === 1 ? 'y' : 'ies'}` : ''
    }.`,
    '/admin/crm/pipeline'
  ).catch((error) => console.error('[whatsapp] opt-out admin notification failed:', error));
};

// --------------------------------------------------------------- messages

const extractContent = (msg: any): { text: string; buttonText?: string } => {
  switch (msg.type) {
    case 'text':
      return { text: msg.text?.body || '' };
    case 'button': // quick-reply button on a template
      return { text: msg.button?.text || '', buttonText: msg.button?.text };
    case 'interactive': {
      const reply = msg.interactive?.button_reply || msg.interactive?.list_reply;
      return { text: reply?.title || '', buttonText: reply?.title };
    }
    case 'image':
    case 'video':
    case 'document':
      return { text: `[${msg.type}]${msg[msg.type]?.caption ? ` ${msg[msg.type].caption}` : ''}` };
    case 'reaction':
      return { text: `[reaction ${msg.reaction?.emoji || ''}]` };
    case 'unsupported': {
      // Something the Cloud API can't hand over (e.g. a poll, a view-once
      // photo, an edited message, or a newer WhatsApp feature). Meta's reason
      // goes in the log's error (inboundError); staff get a plain note.
      const kind = msg.unsupported?.type ? ` (${msg.unsupported.type})` : '';
      return { text: `[They sent something WhatsApp can't show here${kind}. Ask them to send it again as a normal message.]` };
    }
    default:
      return { text: `[${msg.type || 'unknown'}]` };
  }
};

/** Meta's reason when a message didn't reach us in full (type 'unsupported'). */
const inboundError = (msg: any): string | undefined => {
  const err = msg.errors?.[0];
  if (!err) return undefined;
  return [err.code && `Meta ${err.code}`, err.title, err.error_data?.details || err.message]
    .filter(Boolean)
    .join(': ')
    .slice(0, 500);
};

// Prefer the open enquiry for this mobile; fall back to the most recent closed one.
const findEnquiryForMobile = async (mobile: string) =>
  (await Enquiry.findOne({ mobile, stage: { $nin: ['admitted', 'cancelled'] } }).sort({ createdAt: -1 })) ||
  Enquiry.findOne({ mobile }).sort({ createdAt: -1 });

/** @returns false if this message was already processed (webhook redelivery). */
const handleInboundMessage = async (msg: any, profileName: string | undefined, businessNumberId: string) => {
  const waId = String(msg.from || '').replace(/\D/g, '');
  if (!waId || !msg.id) return true;
  // '' for a non-Indian number: still stored and shown to staff, but never
  // matched to (or turned into) an Enquiry.
  const mobile = indianMobileFromWaId(waId) || '';

  const { text, buttonText } = extractContent(msg);
  const enquiry = mobile ? await findEnquiryForMobile(mobile) : null;

  // Insert first: the unique index on providerMessageId makes a redelivered
  // message fail here, before anything else happens twice.
  let log: IMessageLog;
  try {
    log = await MessageLog.create({
      channel: 'whatsapp',
      direction: 'inbound',
      to: businessNumberId || 'business',
      from: waId,
      preview: text.slice(0, 1000),
      status: 'received',
      providerMessageId: msg.id,
      messageType: msg.type,
      ...(inboundError(msg) ? { error: inboundError(msg) } : {}),
      media: inboundMedia(msg),
      enquiryId: enquiry?._id,
    });
  } catch (error: any) {
    if (error?.code === 11000) return false;
    throw error;
  }

  try {
    const sentAt = msg.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date();
    await WhatsAppContact.updateOne(
      { waId },
      {
        $set: { mobile: mobile || waId, ...(profileName ? { profileName: profileName.slice(0, 200) } : {}) },
        $max: { lastInboundAt: sentAt },
      },
      { upsert: true }
    );

    const optedOut = isOptOutMessage(text, buttonText);
    if (optedOut) {
      await applyOptOut(waId, buttonText ? `tapped "${buttonText}"` : 'asked to stop on WhatsApp');
    } else {
      // A person sees every reply until the AI agent (M3) takes over routine chat.
      const preview = text.length > 120 ? `${text.slice(0, 117)}…` : text;
      const title = 'New WhatsApp message 💬';
      const body = `${enquiry?.name || profileName || `…${waId.slice(-4)}`}: ${preview}`;
      if (enquiry) {
        const owner = await User.findById(enquiry.owner).select('role');
        const base = owner?.role === 'counsellor' ? '/counsellor/whatsapp' : '/admin/crm/whatsapp';
        await Notification.create({ recipientId: enquiry.owner, title, message: body, type: 'general', link: `${base}?id=${enquiry._id}` });
      } else {
        // Not in the CRM (e.g. a non-Indian number): listed under "Not in
        // the CRM" in the WhatsApp desk.
        await notifyAdmins(title, body, `/admin/crm/whatsapp?wa=${waId}`);
      }
    }

    for (const handler of inboundHandlers) {
      await handler({ log, waId, mobile, profileName, text, messageType: msg.type, buttonText, enquiry, optedOut });
    }

    // Chat view: link the message to its enquiry (a WhatsApp-initiated chat's
    // first message arrives before the handler creates the enquiry) and
    // count it as unread.
    const linked = enquiry || (mobile ? await findEnquiryForMobile(mobile) : null);
    if (linked) {
      if (!enquiry) await MessageLog.updateOne({ _id: log._id }, { $set: { enquiryId: linked._id } });
      await recordChatActivity(linked._id, 'inbound', text, sentAt);
    }

    // Phone notification (Web Push) for every new message or reply. Never
    // fails the webhook: pushWhatsAppMessage errors are only logged.
    if (!optedOut) {
      await pushWhatsAppMessage({
        name: linked?.name || profileName || `+${waId}`,
        preview: text.length > 140 ? `${text.slice(0, 137)}…` : text,
        waId,
        enquiryId: linked?._id,
        ownerId: linked?.owner,
      }).catch((error) => console.error('[push] WhatsApp notification failed:', error));
    }
  } catch (error) {
    // Roll back the dedupe row so Meta's retry reprocesses this message
    // instead of it being silently swallowed (same pattern as Razorpay).
    await MessageLog.deleteOne({ _id: log._id });
    throw error;
  }
  return true;
};

// --------------------------------------------------------------- statuses

const STATUS_RANK: Record<DeliveryStatus, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

// Meta error codes that mean the person stopped our messages.
const OPT_OUT_ERROR_CODES = new Set([131050]); // user stopped marketing messages

const handleStatus = async (st: any) => {
  if (!st?.id || !st?.status) return;
  const next = st.status as DeliveryStatus;
  if (!(next in STATUS_RANK)) return;
  const at = st.timestamp ? new Date(Number(st.timestamp) * 1000) : new Date();

  const log = await MessageLog.findOne({ providerMessageId: st.id });
  if (log) {
    const current = log.deliveryStatus ? STATUS_RANK[log.deliveryStatus] : 0;
    // Receipts can arrive out of order (read before delivered); never move backwards.
    if (STATUS_RANK[next] > current) log.deliveryStatus = next;
    if (next === 'delivered' && !log.deliveredAt) log.deliveredAt = at;
    if (next === 'read') {
      log.readAt = log.readAt || at;
      log.deliveredAt = log.deliveredAt || at;
    }
    if (next === 'failed') {
      log.failedAt = at;
      const err = st.errors?.[0];
      log.error = `Meta ${err?.code ?? ''} ${err?.title ?? ''} ${err?.error_data?.details ?? ''}`.trim().slice(0, 500);
    }
    const category = st.pricing?.category || st.conversation?.origin?.type;
    if (category) log.pricingCategory = String(category).toLowerCase();
    await log.save();
  }

  if (next === 'failed') {
    const err = st.errors?.[0];
    const waId = String(st.recipient_id || '').replace(/\D/g, '');
    if (waId) {
      await WhatsAppContact.updateOne(
        { waId },
        { $set: { lastDeliveryError: { code: err?.code, title: err?.title, at }, mobile: indianMobileFromWaId(waId) || waId } },
        { upsert: true }
      );
      if (OPT_OUT_ERROR_CODES.has(Number(err?.code))) {
        await applyOptOut(waId, `Meta reported the user stopped our messages (${err?.code})`);
      }
    }
  }
};

// ---------------------------------------------------------------- entry

/** Processes one verified webhook delivery. Throws so the caller can return 500 and Meta retries. */
export const processWhatsAppWebhook = async (body: any): Promise<void> => {
  if (body?.object !== 'whatsapp_business_account') return;

  const runtime = await getWhatsAppRuntime().catch(() => null);
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      if (change.field === 'messages') {
        // Ignore events for any other number on the same WABA.
        const numberId = value.metadata?.phone_number_id;
        if (runtime?.phoneNumberId && numberId && numberId !== runtime.phoneNumberId) continue;

        const names = new Map<string, string>(
          (value.contacts || []).map((c: any) => [String(c.wa_id), c.profile?.name])
        );
        for (const msg of value.messages || []) {
          await handleInboundMessage(msg, names.get(String(msg.from)), numberId || '');
        }
        for (const st of value.statuses || []) {
          await handleStatus(st);
        }
      } else if (change.field === 'message_template_status_update' || change.field === 'template_category_update') {
        await applyTemplateWebhook(change.field, value);
      }
    }
  }
};
