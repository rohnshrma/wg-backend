import Enquiry, { IEnquiry } from '../models/Enquiry';
import Student from '../models/Student';
import WhatsAppContact from '../models/WhatsAppContact';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { phoneSuffixPattern } from '../utils/doNotDisturb';
import { GET_DETAILS_BUTTON } from '../whatsapp/templateDefinitions';
import { afterEnquiryCreated, createIntakeEnquiry, NOT_DECIDED } from './enquiryIntake';
import { InboundWhatsAppMessage, onInboundWhatsApp } from './whatsappInbound';
import { sendFreeformMessage } from './whatsappService';
import { isHumanTakeover } from './whatsappChatState';
import { runAdmissionsAgent } from '../ai/agent';
import { sendFreeformText } from './whatsappService';

/** Runs the AI after the webhook has answered Meta, so Meta never retries while Claude thinks. */
const replyWithAi = (enquiryId: string, waId: string) => {
  setImmediate(() => {
    runAdmissionsAgent(enquiryId, waId)
      .then(async (reply) => {
        if (reply) await sendFreeformText(waId, reply, { enquiryId });
      })
      .catch((error) => console.error('[ai] agent failed', error));
  });
};

/**
 * M2 behaviour for inbound WhatsApp messages (the AI agent replaces the
 * greeting in M3):
 *  - a course picked from the greeting's list is saved on the enquiry;
 *  - an unknown number that messages us becomes a `whatsapp` enquiry and
 *    gets an immediate reply with a course picker. That's a free-form message,
 *    allowed because they wrote first (inside the 24-hour window).
 *
 * Never creates an enquiry for an existing student, a known enquirer (any
 * stage) or an opted-out number.
 */

// Rows of the free-form course picker in the greeting (inside the 24-hour
// window, so free to name courses; never in a template, see templateDefinitions).
export const COURSE_OPTIONS = ['Data Analytics', 'Full Stack / MERN', 'Python', 'Excel / Power BI', 'AI / Other'];
const UNDECIDED = new Set(['', NOT_DECIDED.toLowerCase(), 'other', 'not sure', 'free career counseling']);

export const GREETING_TEXT =
  'Hi! This is the Webigeeks assistant, Sector 14 Gurugram. Thanks for messaging us. Which course are you interested in?';

const courseFromChoice = (text?: string): string | null => {
  if (!text) return null;
  const t = text.trim().toLowerCase();
  return COURSE_OPTIONS.find((c) => c.toLowerCase() === t) || null;
};

const isUndecided = (course?: string) => UNDECIDED.has(String(course || '').trim().toLowerCase());

const coursePicker = (text: string) => ({
  type: 'interactive',
  interactive: {
    type: 'list',
    body: { text },
    action: {
      button: 'Choose a course',
      sections: [{ title: 'Courses', rows: COURSE_OPTIONS.map((title, i) => ({ id: `course_${i}`, title })) }],
    },
  },
});

export const DETAILS_COURSE_QUESTION = 'Thanks! Which course would you like the details for?';
export const counsellorWillReply = (course: string) =>
  `Thanks! A Webigeeks counsellor will reply here with the ${course} details.`;

/**
 * A known enquirer replied (their owner is already notified). Until the M3
 * agent takes over, "Get details" isn't left unanswered: we ask which course
 * if we don't know it, otherwise confirm a counsellor will follow up. Free
 * text is left to the counsellor. All inside the 24-hour window they just
 * opened, so free-form is allowed.
 */
const handleKnownEnquirer = async (msg: InboundWhatsAppMessage, enquiry: IEnquiry) => {
  // A person is handling this chat: never answer automatically over them.
  // (A picked course is still saved, it's just data.)
  const quiet = isHumanTakeover(enquiry);
  const choice = courseFromChoice(msg.buttonText);
  if (choice) {
    const applied = isUndecided(enquiry.course);
    if (applied) await Enquiry.updateOne({ _id: enquiry._id }, { $set: { course: choice } });
    if (!quiet) await sendFreeformMessage(msg.waId, { type: 'text', text: { body: counsellorWillReply(applied ? choice : enquiry.course) } }, { enquiryId: enquiry._id });
    return;
  }
  // M3: typed messages go to the AI (it checks DND, takeover, switch and cap itself).
  if (!quiet && !msg.buttonText && msg.text?.trim()) {
    replyWithAi(String(enquiry._id), msg.waId);
    return;
  }
  if (!quiet && msg.buttonText && msg.buttonText.trim().toLowerCase() === GET_DETAILS_BUTTON.toLowerCase()) {
    const reply = isUndecided(enquiry.course)
      ? coursePicker(DETAILS_COURSE_QUESTION)
      : { type: 'text', text: { body: counsellorWillReply(enquiry.course) } };
    await sendFreeformMessage(msg.waId, reply, { enquiryId: enquiry._id });
  }
};

export const handleInboundForEnquiries = async (msg: InboundWhatsAppMessage): Promise<void> => {
  if (msg.optedOut) return;

  if (msg.enquiry) return handleKnownEnquirer(msg, msg.enquiry);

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
  const sent = await sendFreeformMessage(msg.waId, coursePicker(GREETING_TEXT), { enquiryId: result.enquiry._id });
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
