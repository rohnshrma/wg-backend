import crypto from 'crypto';
import Enquiry from '../models/Enquiry';
import InboundLead, { IInboundLead } from '../models/InboundLead';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { notifyAdmins } from '../utils/notifyAdmins';
import * as parsers from '../justdial/parsers';
import { afterEnquiryCreated, courseForJustdialCategory, createIntakeEnquiry, formatEnquiryDateTime, sendStaffAlert } from './enquiryIntake';

/**
 * Justdial delivers each lead twice, on two channels:
 *  - an SMS with the real mobile number (forwarded by the Android phone),
 *  - an "instant email" with name, category, area and search time but the
 *    mobile hidden (read from Gmail).
 * The SMS creates the Enquiry; the email enriches it. They're matched on
 * the person's name within MERGE_WINDOW_MS. An email with no SMS after 30
 * minutes means the forwarder phone may be off, so admins are alerted.
 *
 * Everything here is untrusted text from outside. It's parsed into fields
 * and stored, never interpreted as instructions.
 */

export const MERGE_WINDOW_MS = 30 * 60 * 1000;
const MISSING_SMS_LOOKBACK_MS = 6 * 60 * 60 * 1000;

const normaliseName = (name?: string) =>
  String(name || '')
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Same person? Exact match on the normalised name, or the same first name
 * when one side is a prefix of the other ("Rahul" vs "Rahul Sharma").
 * Justdial sometimes truncates names on one channel.
 */
export const namesMatch = (a?: string, b?: string): boolean => {
  const x = normaliseName(a);
  const y = normaliseName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [fx] = x.split(' ');
  const [fy] = y.split(' ');
  return fx === fy && (x.startsWith(y) || y.startsWith(x));
};

const preview = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Is this SMS sender one of the configured Justdial sender IDs? */
export const isJustdialSender = (sender: string, allowed: string[]): boolean => {
  // "VM-JUSTDL", "AD-JUSTDL-S" and "JUSTDL" should all match a configured "JUSTDL".
  const strip = (s: string) => s.trim().toUpperCase().replace(/^[A-Z]{2}-/, '');
  const s = strip(sender || '');
  if (!s) return false;
  return allowed.some((a) => {
    const t = strip(a);
    return !!t && (s === t || s.startsWith(`${t}-`));
  });
};

// ------------------------------------------------------------------ merge

const enrichEnquiryFromEmail = async (enquiryId: unknown, email: IInboundLead) => {
  const enquiry = await Enquiry.findById(enquiryId);
  if (!enquiry) return;
  const details = enquiry.sourceDetails || {};
  enquiry.sourceDetails = {
    ...details,
    leadChannel: 'sms+email',
    justdialCategory: details.justdialCategory || email.parsed?.category,
    area: details.area || email.parsed?.area,
    searchedAt: details.searchedAt || email.parsed?.searchedAt,
  };
  await enquiry.save();
};

const link = async (sms: IInboundLead, email: IInboundLead) => {
  await InboundLead.updateOne({ _id: email._id }, { $set: { mergedWith: sms._id, enquiryId: sms.enquiryId } });
  await InboundLead.updateOne({ _id: sms._id }, { $set: { mergedWith: email._id } });
  if (sms.enquiryId) await enrichEnquiryFromEmail(sms.enquiryId, email);
};

const findCounterpart = async (lead: IInboundLead): Promise<IInboundLead | null> => {
  const other = lead.channel === 'sms' ? 'email' : 'sms';
  const t = lead.receivedAt.getTime();
  const candidates = await InboundLead.find({
    channel: other,
    parseStatus: 'parsed',
    mergedWith: { $exists: false },
    receivedAt: { $gte: new Date(t - MERGE_WINDOW_MS), $lte: new Date(t + MERGE_WINDOW_MS) },
  });
  const matches = candidates.filter((c) => namesMatch(c.parsed?.name, lead.parsed?.name));
  matches.sort((a, b) => Math.abs(a.receivedAt.getTime() - t) - Math.abs(b.receivedAt.getTime() - t));
  return matches[0] || null;
};

// -------------------------------------------------------------------- sms

export type IngestResult = { status: 'duplicate' | 'stored_unparsed' | 'parsed'; lead: IInboundLead };

/**
 * Stores one Justdial lead SMS (caller has already checked the sender),
 * parses it, creates the Enquiry and fires the first WhatsApp message.
 */
export const ingestJustdialSms = async (input: { sender: string; text: string; receivedAt?: Date }): Promise<IngestResult> => {
  const text = String(input.text || '').slice(0, 20000);
  const externalId = `sms:${crypto.createHash('sha256').update(`${input.sender}\n${text}`).digest('hex')}`;
  const already = await InboundLead.findOne({ externalId });
  if (already) return { status: 'duplicate', lead: already }; // forwarder retried

  const parsed = parsers.parseJustdialSms(text);
  let lead: IInboundLead;
  try {
    lead = await InboundLead.create({
      channel: 'sms',
      externalId,
      sender: input.sender,
      rawText: text,
      receivedAt: input.receivedAt || new Date(),
      parseStatus: parsed.ok ? 'parsed' : 'failed',
      parseError: parsed.ok ? undefined : parsed.error,
      parsed: parsed.ok ? parsed.lead : undefined,
    });
  } catch (error: any) {
    if (error?.code === 11000) return { status: 'duplicate', lead: (await InboundLead.findOne({ externalId }))! };
    throw error;
  }

  if (!parsed.ok) {
    // A person must see this lead: the raw SMS goes to admins.
    await notifyAdmins(
      'Justdial SMS needs a person ⚠️',
      `Couldn't read this Justdial SMS automatically (${parsed.error}). Add the enquiry by hand: "${preview(text)}"`,
      '/admin/crm/pipeline'
    );
    return { status: 'stored_unparsed', lead };
  }

  const settings = await getWhatsAppSettings();
  const p = parsed.lead;
  const result = await createIntakeEnquiry({
    name: p.name || 'Justdial enquirer',
    mobile: p.mobile || '',
    course: courseForJustdialCategory(p.category, settings.justdialCategoryMap) || p.course,
    source: 'justdial',
    sourceDetails: { leadChannel: 'sms', justdialCategory: p.category, area: p.area, searchedAt: p.searchedAt },
    note: 'Auto-created from Justdial lead SMS',
  });

  if (result.enquiry) {
    lead.enquiryId = result.enquiry._id as any;
    lead.duplicateOfActiveEnquiry = !result.created;
    await lead.save();
  }

  const email = await findCounterpart(lead);
  if (email) await link(lead, email);

  if (result.created) {
    await afterEnquiryCreated(await Enquiry.findById(result.enquiry._id).then((e) => e!));
  } else if (result.reason === 'duplicate') {
    await notifyAdmins(
      'Repeat Justdial enquiry',
      `${result.enquiry!.name} (${result.enquiry!.mobile}) enquired again on Justdial. They're already in the pipeline, so no new card and no new WhatsApp message.`,
      '/admin/crm/pipeline'
    );
  } else {
    await notifyAdmins(
      'Justdial SMS needs a person ⚠️',
      `Read the SMS but couldn't create an enquiry (${result.reason}): "${preview(text)}"`,
      '/admin/crm/pipeline'
    );
  }
  return { status: 'parsed', lead };
};

// ------------------------------------------------------------------ email

/** Stores one Justdial instant email (from the Gmail watcher). */
export const ingestJustdialEmail = async (input: {
  gmailId: string;
  subject: string;
  text: string;
  receivedAt: Date;
}): Promise<IngestResult> => {
  const externalId = `gmail:${input.gmailId}`;
  const already = await InboundLead.findOne({ externalId });
  if (already) return { status: 'duplicate', lead: already };

  const text = String(input.text || '').slice(0, 20000);
  const parsed = parsers.parseJustdialEmail({ subject: input.subject, text });
  let lead: IInboundLead;
  try {
    lead = await InboundLead.create({
      channel: 'email',
      externalId,
      subject: String(input.subject || '').slice(0, 500),
      rawText: text || '(empty)',
      receivedAt: input.receivedAt,
      parseStatus: parsed.ok ? 'parsed' : 'failed',
      parseError: parsed.ok ? undefined : parsed.error,
      parsed: parsed.ok ? parsed.lead : undefined,
    });
  } catch (error: any) {
    if (error?.code === 11000) return { status: 'duplicate', lead: (await InboundLead.findOne({ externalId }))! };
    throw error;
  }

  if (!parsed.ok) {
    await notifyAdmins(
      'Justdial email needs a person ⚠️',
      `Couldn't read this Justdial email automatically (${parsed.error}). Subject: "${preview(input.subject, 120)}"`,
      '/admin/crm/pipeline'
    );
    return { status: 'stored_unparsed', lead };
  }

  const sms = await findCounterpart(lead);
  if (sms) {
    await link(sms, lead);
  } else {
    const p = parsed.lead;
    await notifyAdmins(
      'Justdial enquiry (email) 📩',
      `${p.name}${p.category ? `, ${p.category}` : ''}${p.area ? `, ${p.area}` : ''}. The mobile number arrives by SMS; if it doesn't within 30 minutes you'll get another alert.`,
      '/admin/crm/pipeline'
    );
  }
  return { status: 'parsed', lead };
};

/**
 * Job (every 5 minutes): Justdial emails older than 30 minutes with no
 * matching SMS. Usually means the forwarder phone is off, out of battery or
 * offline, so these leads can't be messaged automatically. Alerts once per email.
 */
export const alertMissingSms = async (): Promise<number> => {
  const now = Date.now();
  const orphans = await InboundLead.find({
    channel: 'email',
    parseStatus: 'parsed',
    mergedWith: { $exists: false },
    missingSmsAlertedAt: { $exists: false },
    receivedAt: { $lte: new Date(now - MERGE_WINDOW_MS), $gte: new Date(now - MISSING_SMS_LOOKBACK_MS) },
  }).limit(20);

  for (const email of orphans) {
    const p = email.parsed || {};
    await notifyAdmins(
      'Justdial SMS missing — check the forwarder phone 📵',
      `${p.name || 'A Justdial enquirer'}${p.category ? ` (${p.category})` : ''} emailed ${Math.round((now - email.receivedAt.getTime()) / 60000)} min ago but no SMS with their number arrived. Is the forwarder phone on? Call them from the Justdial app meanwhile.`,
      '/admin/crm/pipeline'
    );
    await sendStaffAlert([
      p.name || 'Justdial enquirer',
      'mobile not received (check the forwarder phone)',
      p.category || 'unknown',
      `via Justdial email only, ${formatEnquiryDateTime(email.receivedAt)}`,
    ]).catch(
      (error) => console.error('[justdial] missing-SMS staff alert failed:', error)
    );
    await InboundLead.updateOne({ _id: email._id }, { $set: { missingSmsAlertedAt: new Date() } });
  }
  return orphans.length;
};
