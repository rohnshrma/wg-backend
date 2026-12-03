import Enquiry, { EnquirySource, IEnquiry } from '../models/Enquiry';
import User from '../models/User';
import { getWhatsAppSettings, IWhatsAppSettings } from '../models/WhatsAppSettings';
import { getWhatsAppRuntime } from '../config/whatsapp';
import { notifyAdmins } from '../utils/notifyAdmins';
import { sendTemplateMessage } from './whatsappService';

/**
 * The single way an automatically-captured enquiry (website form, Justdial
 * SMS, WhatsApp chat) enters the CRM, so every channel gets the same
 * duplicate guard, owner assignment, alerts and first WhatsApp message.
 * Staff-typed enquiries (POST /api/enquiries) don't come through here and
 * are never auto-messaged.
 */

const SOURCE_LABELS: Record<EnquirySource, string> = {
  justdial: 'Justdial',
  offline_marketing: 'Offline marketing',
  website: 'Website',
  google_maps: 'Google Maps',
  whatsapp: 'WhatsApp',
};

export const NOT_DECIDED = 'Not decided';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 330 * 60 * 1000;

/**
 * "2 Dec 2026", in India time. Built by hand rather than with
 * Intl/toLocaleDateString, whose short months vary by ICU version
 * ("Sep" vs "Sept") and would make template text inconsistent.
 */
export const formatEnquiryDate = (date: Date): string => {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
};

/** "2 Dec 2026 7:42 pm", in India time. */
export const formatEnquiryDateTime = (date: Date): string => {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const h = ist.getUTCHours();
  const m = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${formatEnquiryDate(date)} ${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
};

export const sanitizeMobile = (phone: string): string | null => {
  const digits = String(phone || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};

/** "RAHUL SHARMA" → "Rahul Sharma"; leaves mixed-case names alone. */
export const displayName = (name: string): string => {
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'there';
  if (clean !== clean.toUpperCase() && clean !== clean.toLowerCase()) return clean;
  return clean.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase());
};

const normaliseCategory = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Course for a Justdial category, or null if the category is generic. */
export const courseForJustdialCategory = (
  category: string | undefined,
  map: IWhatsAppSettings['justdialCategoryMap']
): string | null => {
  if (!category) return null;
  const key = normaliseCategory(category);
  return map.find((m) => normaliseCategory(m.category) === key)?.course || null;
};

/**
 * Which approved template opens the conversation, and its parameters
 * (they must match the approved template's variables exactly, see
 * whatsapp/templateDefinitions.ts):
 *  - Justdial, course known (mapped category, or a course in the SMS)
 *    → enquiry_received_course [name, course, date]
 *  - Justdial, course unknown → enquiry_received [name, date]
 *  - website → website_enquiry_generic [name, date]
 *  - otherwise null: WhatsApp-initiated chats are already inside the
 *    24-hour window and get a free-form reply instead.
 * The date is when they enquired (Justdial's search time if we have it).
 */
export const chooseFirstTemplate = (
  enquiry: Pick<IEnquiry, 'name' | 'course' | 'source' | 'sourceDetails'>,
  settings: Pick<IWhatsAppSettings, 'justdialCategoryMap'>,
  now: Date = new Date()
): { templateName: string; params: string[] } | null => {
  const name = displayName(enquiry.name);
  const date = formatEnquiryDate(enquiry.sourceDetails?.searchedAt || now);
  if (enquiry.source === 'justdial') {
    const mapped = courseForJustdialCategory(enquiry.sourceDetails?.justdialCategory, settings.justdialCategoryMap);
    const course = mapped || (enquiry.course && enquiry.course !== NOT_DECIDED ? enquiry.course : null);
    if (course) return { templateName: 'enquiry_received_course', params: [name, course, date] };
    return { templateName: 'enquiry_received', params: [name, date] };
  }
  if (enquiry.source === 'website') return { templateName: 'website_enquiry_generic', params: [name, date] };
  return null;
};

export interface IntakeInput {
  name: string;
  mobile: string;
  course?: string;
  email?: string;
  remarks?: string;
  source: Extract<EnquirySource, 'website' | 'justdial' | 'whatsapp'>;
  sourceDetails?: IEnquiry['sourceDetails'];
  note: string; // first stageHistory note
}

export type IntakeResult =
  | { created: true; enquiry: IEnquiry }
  | { created: false; enquiry: IEnquiry | null; reason: 'invalid_mobile' | 'duplicate' | 'no_admin' };

/**
 * Creates the Enquiry (or finds the active one for this mobile: the
 * existing duplicate guard). Does NOT message anyone; call
 * `afterEnquiryCreated` for that, so callers can respond first.
 */
export const createIntakeEnquiry = async (input: IntakeInput): Promise<IntakeResult> => {
  const mobile = sanitizeMobile(input.mobile);
  if (!mobile) return { created: false, enquiry: null, reason: 'invalid_mobile' };

  const existing = await Enquiry.findOne({ mobile, stage: { $nin: ['admitted', 'cancelled'] } });
  if (existing) return { created: false, enquiry: existing, reason: 'duplicate' };

  // No "system" user exists, so (as before) the longest-standing active
  // admin owns it until a counsellor reassigns it on the board.
  const owner = await User.findOne({ role: 'admin', isActive: true }).sort({ createdAt: 1 });
  if (!owner) return { created: false, enquiry: null, reason: 'no_admin' };

  const settings = await getWhatsAppSettings();
  const draft = {
    name: displayName(input.name).slice(0, 120),
    course: (input.course || NOT_DECIDED).slice(0, 120),
    mobile,
    email: input.email || undefined,
    remarks: input.remarks,
    source: input.source,
    sourceDetails: input.sourceDetails,
  };
  const first = chooseFirstTemplate(draft as any, settings);

  const enquiry = await Enquiry.create({
    ...draft,
    stage: 'new_enquiry',
    owner: owner._id,
    createdBy: owner._id,
    stageHistory: [{ fromStage: null, toStage: 'new_enquiry', changedBy: owner._id, changedAt: new Date(), note: input.note }],
    ...(first
      ? { firstContact: { status: 'pending', templateName: first.templateName, params: first.params, queuedAt: new Date(), attempts: 0 } }
      : {}),
  });
  return { created: true, enquiry };
};

const MAX_ATTEMPTS = 3;

/**
 * Sends the queued first template for one enquiry. Safe to call any number
 * of times from anywhere (the immediate trigger and the 1-minute sweeper):
 * it claims the send with an atomic pending → sending update, so at most one
 * caller ever sends.
 */
export const sendFirstContact = async (enquiryId: unknown): Promise<void> => {
  const enquiry = await Enquiry.findOneAndUpdate(
    { _id: enquiryId, 'firstContact.status': 'pending' },
    { $set: { 'firstContact.status': 'sending' }, $inc: { 'firstContact.attempts': 1 } },
    { new: true }
  );
  if (!enquiry?.firstContact?.templateName) return;

  const finish = (status: 'sent' | 'skipped' | 'failed' | 'pending', extra: Record<string, unknown> = {}) =>
    Enquiry.updateOne({ _id: enquiry._id }, { $set: { 'firstContact.status': status, ...extra } });

  const settings = await getWhatsAppSettings();
  if (!settings.autoFirstContact) return void (await finish('skipped', { 'firstContact.reason': 'automatic first message is switched off' }));
  if (enquiry.doNotDisturb) return void (await finish('skipped', { 'firstContact.reason': 'dnd' }));

  const result = await sendTemplateMessage({
    to: enquiry.mobile,
    templateName: enquiry.firstContact.templateName,
    bodyParams: enquiry.firstContact.params,
    enquiryId: enquiry._id,
  });

  if (result.ok) {
    await finish('sent', { 'firstContact.sentAt': new Date(), 'firstContact.messageId': result.messageId, 'firstContact.reason': undefined });
  } else if (result.reason === 'dnd') {
    await finish('skipped', { 'firstContact.reason': 'dnd' });
  } else if (result.reason === 'api_error' && enquiry.firstContact.attempts < MAX_ATTEMPTS) {
    // Transient Meta/network error: back to the queue, the sweeper retries.
    await finish('pending', { 'firstContact.reason': result.error?.slice(0, 500) });
  } else {
    // Switched off, not configured, template not approved, or out of
    // retries. Not retried later: a "first reply" hours late is worse than a
    // human picking it up, and admins already have the enquiry alert.
    await finish('failed', { 'firstContact.reason': `${result.reason}${result.error ? `: ${result.error}` : ''}`.slice(0, 500) });
  }
};

/**
 * Staff WhatsApp alert, by template, to every configured alert number.
 * Params: [name, mobile, course, "via <channel>, <date time>"].
 */
export const sendStaffAlert = async (params: [string, string, string, string]): Promise<void> => {
  const runtime = await getWhatsAppRuntime();
  await Promise.all(
    runtime.adminAlertNumbers.map((to) =>
      sendTemplateMessage({ to, templateName: 'staff_new_enquiry_alert', bodyParams: params })
    )
  );
};

/**
 * Everything that follows a new enquiry: first WhatsApp message to the
 * enquirer (queued template, normally out within seconds), in-app admin
 * notification, and the staff WhatsApp alert. Fire-and-forget from request
 * handlers; awaited in tests and jobs.
 */
export const afterEnquiryCreated = async (
  enquiry: IEnquiry,
  opts: { notifyAdminsInApp?: boolean } = {}
): Promise<void> => {
  const tasks: Promise<unknown>[] = [
    sendStaffAlert([
      enquiry.name,
      enquiry.mobile,
      enquiry.course,
      `via ${SOURCE_LABELS[enquiry.source]}, ${formatEnquiryDateTime(enquiry.createdAt || new Date())}`,
    ]),
  ];
  if (opts.notifyAdminsInApp !== false) {
    tasks.push(
      notifyAdmins(
        `New ${SOURCE_LABELS[enquiry.source]} enquiry 🔔`,
        `${enquiry.name} (${enquiry.course}), ${enquiry.mobile}`,
        '/admin/crm/pipeline'
      )
    );
  }
  // First message to the enquirer goes first: it's the 60-second promise.
  if (enquiry.firstContact?.status === 'pending') tasks.unshift(sendFirstContact(enquiry._id));
  const results = await Promise.allSettled(tasks);
  for (const r of results) if (r.status === 'rejected') console.error('[intake] post-create task failed:', r.reason);
};

/**
 * Sweeper (every minute): sends first messages that were queued but not
 * sent, e.g. the server restarted between creating the enquiry and sending,
 * or a transient Meta error. Only looks back 30 minutes, matching the
 * "reply fast or hand to a human" rule; and unsticks sends that crashed
 * mid-flight.
 */
export const sweepFirstContacts = async (): Promise<number> => {
  const now = Date.now();
  await Enquiry.updateMany(
    {
      'firstContact.status': 'sending',
      'firstContact.queuedAt': { $lt: new Date(now - 5 * 60 * 1000) },
      'firstContact.attempts': { $lt: MAX_ATTEMPTS },
    },
    { $set: { 'firstContact.status': 'pending' } }
  );
  const due = await Enquiry.find({
    'firstContact.status': 'pending',
    'firstContact.queuedAt': { $gte: new Date(now - 30 * 60 * 1000) },
  })
    .select('_id')
    .limit(50);
  for (const e of due) await sendFirstContact(e._id);
  // Anything older still pending is too late to be a "first reply".
  await Enquiry.updateMany(
    { 'firstContact.status': { $in: ['pending', 'sending'] }, 'firstContact.queuedAt': { $lt: new Date(now - 30 * 60 * 1000) } },
    { $set: { 'firstContact.status': 'failed', 'firstContact.reason': 'not sent within 30 minutes' } }
  );
  return due.length;
};
