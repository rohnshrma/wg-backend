import Enquiry from '../models/Enquiry';
import MessageLog from '../models/MessageLog';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { sendTemplateMessage } from '../services/whatsappService';

const DAYS = [1, 3, 7];

const shortDate = (d: Date) => d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });

/**
 * Sends the approved `enquiry_followup` template ([name, enquiry date]) on
 * days 1, 3 and 7 after the first message. Stops for good on any reply,
 * DND, or once the enquiry moves past follow-up.
 */
export const runEnquiryFollowUps = async (): Promise<void> => {
  const settings = await getWhatsAppSettings();
  if (!settings.enabled) return;

  const list = await Enquiry.find({
    doNotDisturb: { $ne: true },
    stage: { $in: ['new_enquiry', 'follow_up'] },
    'firstContact.status': 'sent',
    'whatsapp.followUpsSent': { $not: { $gte: 3 } },
  }).limit(200);

  for (const enquiry of list) {
    const sentCount = enquiry.whatsapp?.followUpsSent ?? 0;
    const firstSentAt = enquiry.firstContact?.sentAt;
    if (!firstSentAt || firstSentAt.getTime() + DAYS[sentCount] * 86400e3 > Date.now()) continue;

    if (await MessageLog.exists({ enquiryId: enquiry._id, direction: 'inbound' })) {
      await Enquiry.updateOne({ _id: enquiry._id }, { $set: { 'whatsapp.followUpsSent': 3 } });
      continue;
    }

    const result = await sendTemplateMessage({
      to: enquiry.mobile,
      templateName: 'enquiry_followup',
      bodyParams: [enquiry.name.split(' ')[0] || 'there', shortDate(enquiry.enquiryDate)],
      enquiryId: enquiry._id as any,
    });
    // DND or a bad number: never try again
    const next = result.ok ? sentCount + 1 : result.reason === 'dnd' ? 3 : sentCount;
    await Enquiry.updateOne({ _id: enquiry._id }, { $set: { 'whatsapp.followUpsSent': next, 'whatsapp.lastFollowUpAt': new Date() } });
  }
};
