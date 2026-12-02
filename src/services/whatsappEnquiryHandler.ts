import Enquiry, { IEnquiry } from '../models/Enquiry';
import Student from '../models/Student';
import WhatsAppContact from '../models/WhatsAppContact';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { phoneSuffixPattern } from '../utils/doNotDisturb';
import { COURSE_CHOICE_BUTTONS, NOT_INTERESTED_BUTTON } from '../whatsapp/templateDefinitions';
import { afterEnquiryCreated, createIntakeEnquiry, NOT_DECIDED } from './enquiryIntake';
import { InboundWhatsAppMessage, onInboundWhatsApp } from './whatsappInbound';
import { sendFreeformMessage } from './whatsappService';

/**
 * M2 behaviour for inbound WhatsApp messages (the AI agent replaces the
 * greeting in M3):
 *  - a course tapped on a template button / list row is saved on the enquiry;
 *  - an unknown number that messages us becomes a `whatsapp` enquiry and
 *    gets an immediate reply with a course picker. That's a free-form message,
 *    allowed because they wrote first (inside the 24-hour window).
 *
 * Never creates an enquiry for an existing student, a known enquirer (any
 * stage) or an opted-out number.
 */

const COURSE_OPTIONS = COURSE_CHOICE_BUTTONS.filter((c) => c !== NOT_INTERESTED_BUTTON);
const UNDECIDED = new Set(['', NOT_DECIDED.toLowerCase(), 'other', 'not sure', 'free career counseling']);

export const GREETING_TEXT =
  'Hi! This is the Webigeeks assistant, Sector 14 Gurugram. Thanks for messaging us. Which course are you interested in?';

const courseFromChoice = (text?: string): string | null => {
  if (!text) return null;
  const t = text.trim().toLowerCase();
  return COURSE_OPTIONS.find((c) => c.toLowerCase() === t) || null;
};

const applyCourseChoice = async (enquiry: IEnquiry, choice: string) => {
  if (!UNDECIDED.has(String(enquiry.course || '').trim().toLowerCase())) return;
  await Enquiry.updateOne({ _id: enquiry._id }, { $set: { course: choice } });
};

export const handleInboundForEnquiries = async (msg: InboundWhatsAppMessage): Promise<void> => {
  if (msg.optedOut) return;

  if (msg.enquiry) {
    const choice = courseFromChoice(msg.buttonText);
    if (choice) await applyCourseChoice(msg.enquiry, choice);
    return; // known enquirer: their owner was already notified
  }

  const pattern = phoneSuffixPattern(msg.mobile);
  if (pattern && (await Student.exists({ studentContactNumber: { $regex: pattern } }))) return;
  if (await WhatsAppContact.exists({ waId: msg.waId, optedOut: true })) return;

  const result = await createIntakeEnquiry({
    name: msg.profileName || 'WhatsApp enquirer',
    mobile: msg.mobile,
    course: courseFromChoice(msg.buttonText) || undefined,
    remarks: msg.text.slice(0, 2000),
    source: 'whatsapp',
    sourceDetails: { leadChannel: 'whatsapp' },
    note: 'Auto-created: they messaged our WhatsApp number first',
  });
  if (!result.created) return; // non-Indian number / no admin: the inbound notification covers it

  await afterEnquiryCreated(result.enquiry);

  const settings = await getWhatsAppSettings();
  if (!settings.autoFirstContact) {
    await Enquiry.updateOne(
      { _id: result.enquiry._id },
      { $set: { firstContact: { status: 'skipped', reason: 'automatic first message is switched off', attempts: 0, queuedAt: new Date() } } }
    );
    return;
  }

  const queuedAt = new Date();
  const sent = await sendFreeformMessage(
    msg.waId,
    {
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: GREETING_TEXT },
        action: {
          button: 'Choose a course',
          sections: [{ title: 'Courses', rows: COURSE_OPTIONS.map((title, i) => ({ id: `course_${i}`, title })) }],
        },
      },
    },
    { enquiryId: result.enquiry._id }
  );
  await Enquiry.updateOne(
    { _id: result.enquiry._id },
    {
      $set: {
        firstContact: {
          status: sent.ok ? 'sent' : sent.reason === 'dnd' ? 'skipped' : 'failed',
          templateName: 'greeting (free-form)',
          queuedAt,
          attempts: 1,
          ...(sent.ok ? { sentAt: new Date(), messageId: sent.messageId } : { reason: `${sent.reason}${sent.error ? `: ${sent.error}` : ''}`.slice(0, 500) }),
        },
      },
    }
  );
};

let registered = false;
export const registerWhatsAppEnquiryHandler = (): void => {
  if (registered) return;
  registered = true;
  onInboundWhatsApp(handleInboundForEnquiries);
};
