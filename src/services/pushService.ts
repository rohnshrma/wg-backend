import webpush from 'web-push';
import { Types } from 'mongoose';
import PushSubscription from '../models/PushSubscription';
import IntegrationState from '../models/IntegrationState';
import User from '../models/User';

/**
 * Web Push: real phone/desktop notifications from the CRM, even with the
 * browser closed (Android Chrome; iPhone only when the CRM is added to the
 * Home screen, iOS 16.4+).
 *
 * Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY from the environment if both are
 * set; otherwise a key pair is generated once and kept in the database
 * (IntegrationState key "web_push"), so nothing has to be pasted into Render.
 * Changing the keys later invalidates every existing subscription (users
 * just tap "Enable notifications" again).
 */

const STATE_KEY = 'web_push';
const SUBJECT = 'https://webigeeks.com';

let cached: { publicKey: string; privateKey: string } | null = null;

export const getVapidKeys = async (): Promise<{ publicKey: string; privateKey: string }> => {
  if (cached) return cached;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    cached = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    return cached;
  }
  const generated = webpush.generateVAPIDKeys();
  // $setOnInsert: if two instances race, both end up with the first pair.
  const doc: any = await IntegrationState.findOneAndUpdate(
    { key: STATE_KEY, 'data.publicKey': { $exists: true } },
    { $setOnInsert: { key: STATE_KEY, data: { publicKey: generated.publicKey, privateKey: generated.privateKey } } },
    { upsert: true, new: true }
  )
    .lean()
    .catch(async (error: any) => {
      // Duplicate key: a "web_push" doc without keys exists, or a parallel insert won. Fill it in if needed.
      if (error?.code !== 11000) throw error;
      await IntegrationState.updateOne(
        { key: STATE_KEY, 'data.publicKey': { $exists: false } },
        { $set: { 'data.publicKey': generated.publicKey, 'data.privateKey': generated.privateKey } }
      );
      return IntegrationState.findOne({ key: STATE_KEY }).lean();
    });
  cached = { publicKey: doc.data.publicKey, privateKey: doc.data.privateKey };
  return cached;
};

/** For tests. */
export const resetPushKeyCache = () => {
  cached = null;
};

export interface PushPayload {
  title: string;
  body: string;
  /** Path to open when the notification is tapped. */
  url: string;
  /** Same tag = replaces the previous notification (one per chat, not a pile). */
  tag?: string;
}

/**
 * Sends to every registered browser of these users. Never throws: a push
 * failure must not break whatever triggered it (e.g. the WhatsApp webhook).
 */
export const sendPushToUsers = async (
  userIds: (Types.ObjectId | string)[],
  payloadFor: PushPayload | ((userId: string) => PushPayload)
): Promise<{ sent: number; failed: number; removed: number }> => {
  const result = { sent: 0, failed: 0, removed: 0 };
  try {
    const ids = [...new Set(userIds.map(String))];
    if (ids.length === 0) return result;
    const subs = await PushSubscription.find({ userId: { $in: ids } });
    if (subs.length === 0) return result;

    const { publicKey, privateKey } = await getVapidKeys();
    await Promise.all(
      subs.map(async (sub) => {
        const payload = typeof payloadFor === 'function' ? payloadFor(String(sub.userId)) : payloadFor;
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
            JSON.stringify(payload),
            { TTL: 60 * 60, urgency: 'high', vapidDetails: { subject: SUBJECT, publicKey, privateKey } }
          );
          result.sent++;
          await PushSubscription.updateOne({ _id: sub._id }, { $set: { lastSuccessAt: new Date() } });
        } catch (error: any) {
          // 404/410: the browser unsubscribed or the subscription expired.
          if (error?.statusCode === 404 || error?.statusCode === 410) {
            await PushSubscription.deleteOne({ _id: sub._id });
            result.removed++;
          } else {
            result.failed++;
            console.error('[push] send failed:', error?.statusCode || '', error?.body || error?.message || error);
          }
        }
      })
    );
  } catch (error) {
    console.error('[push] could not send:', error);
  }
  return result;
};

/**
 * A WhatsApp message arrived on the desk number. Goes to the enquiry's owner
 * and to every active admin (admins see every chat), each with the link to
 * the chat in their own section of the CRM.
 */
export const pushWhatsAppMessage = async (opts: {
  name: string;
  preview: string;
  waId: string;
  enquiryId?: Types.ObjectId | string | null;
  ownerId?: Types.ObjectId | string | null;
}) => {
  const admins = await User.find({ role: 'admin', isActive: true }).select('_id role').lean();
  const owner = opts.ownerId ? await User.findById(opts.ownerId).select('_id role isActive').lean() : null;
  const recipients = [...admins.map((a) => String(a._id))];
  if (owner && (owner as any).isActive !== false && !recipients.includes(String(owner._id))) recipients.push(String(owner._id));

  const roleOf = (id: string) => (owner && String(owner._id) === id ? (owner as any).role : 'admin');
  return sendPushToUsers(recipients, (userId) => {
    const base = roleOf(userId) === 'counsellor' ? '/counsellor/whatsapp' : '/admin/crm/whatsapp';
    return {
      title: `💬 ${opts.name}`,
      body: opts.preview || 'New WhatsApp message',
      url: opts.enquiryId ? `${base}?id=${opts.enquiryId}` : `/admin/crm/whatsapp?wa=${opts.waId}`,
      tag: `wa-${opts.waId}`,
    };
  });
};
