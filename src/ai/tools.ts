import Anthropic from '@anthropic-ai/sdk';
import Course from '../models/Course';
import FaqEntry from '../models/FaqEntry';
import DemoSlot from '../models/DemoSlot';
import Enquiry from '../models/Enquiry';
import { notifyAdmins } from '../utils/notifyAdmins';
import MessageLog from '../models/MessageLog';
import { WORKING_STATUSES } from '../models/Enquiry';
import { sendFreeformMessage } from '../services/whatsappService';

const schema = (properties: Record<string, unknown>, required: string[] = []): Anthropic.Tool.InputSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_course_info',
    description: 'Look up a WebiGeeks course: duration, level, technologies, curriculum modules, projects. Never contains fees. Pass a course name or keyword.',
    input_schema: schema({ query: { type: 'string' } }, ['query']),
  },
  {
    name: 'get_faq',
    description: 'Search the approved FAQ (address, timings, demo days, certificates, job assistance, online/classroom). Answer general questions only from this.',
    input_schema: schema({ query: { type: 'string' } }, ['query']),
  },
  {
    name: 'list_demo_slots',
    description: 'List upcoming free demo slots that still have seats.',
    input_schema: schema({}),
  },
  {
    name: 'book_demo',
    description: 'Book the student into a demo slot after they clearly chose one. Moves the enquiry to demo_scheduled.',
    input_schema: schema({ slotId: { type: 'string' } }, ['slotId']),
  },
  {
    name: 'send_brochure',
    description: 'Send the curriculum PDF for a course on WhatsApp.',
    input_schema: schema({ course: { type: 'string' } }, ['course']),
  },
  {
    name: 'update_enquiry',
    description: 'Save details the student told you.',
    input_schema: schema({
      course: { type: 'string' },
      education: { type: 'string' },
      workingStatus: { type: 'string', enum: ['student', 'working', 'fresher', 'other'] },
      preferredBatch: { type: 'string' },
      startDate: { type: 'string' },
    }),
  },
  {
    name: 'handoff_to_human',
    description: 'Hand the chat to a counsellor and stop replying. Use for fee/discount/EMI pressure, complaints, "talk to a person", existing students, or anything you are unsure about.',
    input_schema: schema({ reason: { type: 'string' }, summary: { type: 'string' } }, ['reason', 'summary']),
  },
];

// Only these two PDFs are public and free of fees (wg-frontend/public/downloads).
const BROCHURES: { match: RegExp; url: string; filename: string }[] = [
  { match: /data|analyt/i, url: 'https://webigeeks.com/downloads/data-analytics-curriculum.pdf', filename: 'WebiGeeks-Data-Analytics-Curriculum.pdf' },
  { match: /mern|full ?stack|web dev/i, url: 'https://webigeeks.com/downloads/mern-stack-curriculum.pdf', filename: 'WebiGeeks-MERN-Curriculum.pdf' },
];

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ist = (d: Date) =>
  d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Fees are deliberately left out: the model must never see them.
const publicCourse = (c: any) => ({
  title: c.title,
  duration: c.duration,
  mode: 'online and classroom',
  level: c.level,
  technologies: c.technologies,
  modules: (c.curriculum ?? []).map((m: any) => m.moduleTitle),
  projects: (c.projects ?? []).map((p: any) => p.title),
});

export interface ToolContext {
  enquiryId: string;
  waId: string; // the student's WhatsApp number
  handedOff?: boolean; // set once handoff_to_human ran in this reply
  brochuresSent?: number;
}

const NOT_DECIDED = new Set(['', 'not decided', 'other', 'not sure', 'free career counseling', 'free career counselling']);
const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);
const MIN_NOTICE_MS = 2 * 3600e3; // no booking less than 2 hours ahead

export const runTool = async (name: string, input: any, ctx: ToolContext): Promise<string> => {
  switch (name) {
    case 'get_course_info': {
      const rx = new RegExp(escapeRx(String(input?.query ?? '')), 'i');
      const list = await Course.find({ isActive: true, $or: [{ title: rx }, { slug: rx }, { technologies: rx }] })
        .select('-fees')
        .limit(3)
        .lean();
      if (list.length) return JSON.stringify(list.map(publicCourse));
      const all = await Course.find({ isActive: true }).select('title').lean();
      return `No exact match. Courses offered: ${all.map((c) => c.title).join(', ')}.`;
    }

    case 'get_faq': {
      const words = String(input?.query ?? '')
        .split(/\s+/)
        .filter((w) => w.length > 2)
        .map(escapeRx);
      if (!words.length) return 'Not in the FAQ. Do not guess: hand off.';
      const rx = new RegExp(words.join('|'), 'i');
      const hits = await FaqEntry.find({ isActive: true, $or: [{ question: rx }, { answer: rx }, { topic: rx }] }).limit(5).lean();
      return hits.length
        ? JSON.stringify(hits.map((h) => ({ question: h.question, answer: h.answer })))
        : 'Not in the FAQ. Do not guess: hand off.';
    }

    case 'list_demo_slots': {
      const slots = await DemoSlot.find({ isActive: true, startsAt: { $gt: new Date(Date.now() + 2 * 3600e3) } })
        .sort({ startsAt: 1 })
        .limit(10)
        .lean();
      const open = slots.filter((s) => s.bookings.length < s.seats);
      return open.length
        ? JSON.stringify(open.map((s) => ({ slotId: String(s._id), when: ist(s.startsAt), course: s.course || 'any' })))
        : 'No open slots right now. Say a counsellor will confirm a time, then hand off.';
    }

    case 'book_demo': {
      // One upcoming demo per student: a hijacked model can't fill every slot.
      const existing = await DemoSlot.findOne({ 'bookings.enquiryId': ctx.enquiryId, startsAt: { $gt: new Date() } }).lean();
      if (existing) return `Already booked for ${ist(existing.startsAt)}. To change it, tell the student a counsellor will help and call handoff_to_human.`;
      const slot = await DemoSlot.findOneAndUpdate(
        {
          _id: String(input?.slotId ?? ''),
          isActive: true,
          startsAt: { $gt: new Date(Date.now() + MIN_NOTICE_MS) },
          'bookings.enquiryId': { $ne: ctx.enquiryId },
          $expr: { $lt: [{ $size: '$bookings' }, '$seats'] },
        },
        { $push: { bookings: { enquiryId: ctx.enquiryId, by: 'ai', bookedAt: new Date() } } },
        { new: true }
      ).catch(() => null);
      if (!slot) return 'That slot is full or invalid. Offer another one.';
      const enquiry = await Enquiry.findById(ctx.enquiryId);
      if (enquiry && ['new_enquiry', 'follow_up', 'demo_done'].includes(enquiry.stage)) {
        enquiry.stageHistory.push({
          fromStage: enquiry.stage,
          toStage: 'demo_scheduled',
          changedBy: enquiry.owner,
          changedAt: new Date(),
          note: 'by: AI assistant',
        });
        enquiry.stage = 'demo_scheduled';
        await enquiry.save();
      }
      await notifyAdmins('Demo booked by the AI', `${enquiry?.name ?? 'An enquirer'}: ${ist(slot.startsAt)}`, `/admin/crm/whatsapp?id=${ctx.enquiryId}`);
      return `Booked: ${ist(slot.startsAt)}. Venue: M-18, Ground Floor, Old DLF Colony, Sector 14, Gurugram (map https://maps.app.goo.gl/h2T6wqvd4njcGM2K7). The counsellor will confirm if they prefer online.`;
    }

    case 'send_brochure': {
      const b = BROCHURES.find((x) => x.match.test(String(input?.course ?? '')));
      if (!b) return 'No brochure for that course yet. Say a counsellor will share the details, then hand off.';
      // At most one brochure per reply, and the same one not twice in a day.
      if (ctx.brochuresSent) return 'A brochure was already sent in this reply.';
      const dayAgo = new Date(Date.now() - 86400e3);
      if (await MessageLog.exists({ enquiryId: ctx.enquiryId, messageType: 'document', status: 'sent', preview: { $regex: escapeRx(b.filename) }, createdAt: { $gt: dayAgo } })) {
        return 'This brochure was already sent today. Do not send it again.';
      }
      ctx.brochuresSent = (ctx.brochuresSent ?? 0) + 1;
      const sent = await sendFreeformMessage(
        ctx.waId,
        { type: 'document', document: { link: b.url, filename: b.filename } },
        { enquiryId: ctx.enquiryId }
      );
      return sent.ok ? 'Brochure sent.' : 'Could not send the brochure. Say a counsellor will share it.';
    }

    case 'update_enquiry': {
      const enquiry = await Enquiry.findById(ctx.enquiryId);
      if (!enquiry) return 'Enquiry not found.';
      const notes: string[] = [];
      const course = clean(input?.course, 80);
      // Only fill a course nobody has set; a change of mind is noted for the counsellor instead.
      if (course && NOT_DECIDED.has(String(enquiry.course || '').trim().toLowerCase())) enquiry.course = course;
      else if (course && course.toLowerCase() !== String(enquiry.course).toLowerCase()) notes.push(`Also asked about: ${course}`);
      const education = clean(input?.education, 120);
      if (education && !enquiry.education) enquiry.education = education;
      if ((WORKING_STATUSES as readonly string[]).includes(input?.workingStatus) && !enquiry.workingStatus) enquiry.workingStatus = input.workingStatus;
      const batch = clean(input?.preferredBatch, 100);
      const start = clean(input?.startDate, 100);
      if (batch) notes.push(`Preferred batch: ${batch}`);
      if (start) notes.push(`Wants to start: ${start}`);
      // Staff notes are kept: the AI only appends a dated line.
      if (notes.length) {
        const line = `[AI ${new Date().toISOString().slice(0, 10)}] ${notes.join('; ')}`;
        enquiry.remarks = (enquiry.remarks ? `${enquiry.remarks}\n${line}` : line).slice(-2000);
      }
      await enquiry.save();
      return 'Saved.';
    }

    case 'handoff_to_human': {
      const reason = String(input?.reason ?? 'unsure').slice(0, 300);
      const summary = String(input?.summary ?? '').slice(0, 1000);
      await Enquiry.updateOne({ _id: ctx.enquiryId }, { $set: { 'whatsapp.aiPaused': true, 'whatsapp.handoffReason': reason } });
      ctx.handedOff = true;
      await notifyAdmins('AI handed a WhatsApp chat to you', `${reason}\n${summary}`, `/admin/crm/whatsapp?id=${ctx.enquiryId}`);
      return 'Handed off. Tell the student in one short line that a counsellor will reply soon, then stop.';
    }

    default:
      return `Unknown tool: ${name}`;
  }
};
