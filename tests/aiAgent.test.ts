import { TEST_APP_SECRET, TEST_PHONE_NUMBER_ID } from './setup/whatsappEnv';
import crypto from 'crypto';
import request from 'supertest';
import axios from 'axios';
import app from '../src/app';
import env from '../src/config/env';
import User from '../src/models/User';
import Course from '../src/models/Course';
import Enquiry from '../src/models/Enquiry';
import MessageLog from '../src/models/MessageLog';
import Notification from '../src/models/Notification';
import WhatsAppTemplate from '../src/models/WhatsAppTemplate';
import WhatsAppSettings from '../src/models/WhatsAppSettings';
import FaqEntry from '../src/models/FaqEntry';
import DemoSlot from '../src/models/DemoSlot';
import AiUsage from '../src/models/AiUsage';
import transporter from '../src/config/email';
import { seedTemplates } from '../src/services/whatsappTemplateService';
import { runTool } from '../src/ai/tools';
import { runEnquiryFollowUps } from '../src/jobs/enquiryFollowUps';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

// Scripted Claude: each test queues the responses it wants.
const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    status = 500;
  }
  const Anthropic: any = jest.fn().mockImplementation(() => ({ messages: { create: (...a: unknown[]) => mockCreate(...a) } }));
  Anthropic.APIError = APIError;
  return { __esModule: true, default: Anthropic };
});

const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0 };
const say = (text: string) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage });
const callTool = (name: string, input: Record<string, unknown>, id = 'tu_1') => ({
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id, name, input }],
  usage,
});

const MOBILE = '9812345678';
const WA = '919812345678';

beforeAll(connectTestDB);
afterAll(disconnectTestDB);

let post: jest.SpyInstance;
let n = 0;
beforeEach(async () => {
  (env as any).ANTHROPIC_API_KEY = 'test-key';
  mockCreate.mockReset();
  jest.spyOn(transporter, 'sendMail').mockResolvedValue({} as any);
  post = jest.spyOn(axios, 'post').mockImplementation(async () => ({ data: { messages: [{ id: `wamid.out-${++n}` }] } }));
  await WhatsAppSettings.create({ key: 'default', enabled: true, aiEnabled: true, adminAlertNumbers: [] });
  await seedTemplates();
  await WhatsAppTemplate.updateMany({}, { status: 'APPROVED' });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await clearTestDB();
});

const login = async (email: string, role: 'admin' | 'counsellor') => {
  const user = await User.create({ email, password: 'Password123', role, name: email.split('@')[0] });
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: 'Password123' });
  return { agent, user };
};

const makeEnquiry = async (overrides: Record<string, unknown> = {}) => {
  const owner = await User.create({ email: `o${++n}@x.com`, password: 'Password123', role: 'admin' });
  return Enquiry.create({ name: 'Rahul Sharma', course: 'MERN', mobile: MOBILE, source: 'website', stage: 'new_enquiry', owner: owner._id, createdBy: owner._id, ...overrides });
};

const sign = (body: string) => `sha256=${crypto.createHmac('sha256', TEST_APP_SECRET).update(body).digest('hex')}`;
const inbound = (text: string) => {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: TEST_PHONE_NUMBER_ID },
      contacts: [{ wa_id: WA, profile: { name: 'Rahul' } }],
      messages: [{ from: WA, id: `wamid.in-${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
    } }] }],
  });
  return request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
};

const settle = () => new Promise((r) => setTimeout(r, 300));
const sentTexts = () =>
  post.mock.calls.map((c) => c[1]).filter((d: any) => d?.type === 'text').map((d: any) => d.text.body as string);

describe('M3 AI agent: when it replies and when it stays quiet', () => {
  it('answers a typed question, logs the reply and the cost', async () => {
    const e = await makeEnquiry();
    mockCreate.mockResolvedValueOnce(say('Hi! I am the WebiGeeks assistant. MERN is 7 months.'));
    await inbound('MERN kitne mahine ka hai?').expect(200);
    await settle();

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const req = mockCreate.mock.calls[0][0];
    expect(req.model).toBe('claude-haiku-5-5');
    expect(req.messages[req.messages.length - 1].content).toContain('<student_message>MERN kitne mahine ka hai?</student_message>');
    expect(sentTexts()).toContain('Hi! I am the WebiGeeks assistant. MERN is 7 months.');
    expect(await MessageLog.exists({ enquiryId: e._id, direction: 'outbound', status: 'sent' })).toBeTruthy();
    expect(await AiUsage.countDocuments({ enquiryId: e._id })).toBe(1);
  });

  const quietCases: [string, () => Promise<unknown>][] = [
    ['AI switched off', () => WhatsAppSettings.updateOne({}, { aiEnabled: false })],
    ['WhatsApp switched off', () => WhatsAppSettings.updateOne({}, { enabled: false })],
    ['no API key', async () => { (env as any).ANTHROPIC_API_KEY = undefined; }],
    ['monthly cap reached', () => AiUsage.create({ modelName: 'claude-haiku-5-5', costInr: 1000, month: new Date().toISOString().slice(0, 7) })],
  ];
  it.each(quietCases)('stays quiet: %s', async (_label, setup) => {
    await makeEnquiry();
    await setup();
    await inbound('hello').expect(200);
    await settle();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(sentTexts()).toHaveLength(0);
  });

  it('stays quiet when a person has taken over, after a handoff, and once admitted', async () => {
    for (const overrides of [
      { 'whatsapp.humanTakeover': { active: true } },
      { 'whatsapp.aiPaused': true },
      { stage: 'admitted' },
    ]) {
      await Enquiry.deleteMany({});
      await makeEnquiry(overrides);
      await inbound('hello').expect(200);
      await settle();
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('never replies to a STOP (DND)', async () => {
    const e = await makeEnquiry();
    await inbound('STOP').expect(200);
    await settle();
    expect(mockCreate).not.toHaveBeenCalled();
    expect((await Enquiry.findById(e._id))!.doNotDisturb).toBe(true);
  });

  it('runs tools and sends the result back to Claude in one message', async () => {
    await makeEnquiry();
    await Course.create({ title: 'MERN Stack', slug: 'mern-stack-development', shortDescription: 's', fullDescription: 'f', thumbnailUrl: 't', duration: '7 Months', fees: 45000, curriculum: [{ moduleTitle: 'React', topics: [] }] });
    mockCreate.mockResolvedValueOnce(callTool('get_course_info', { query: 'MERN' })).mockResolvedValueOnce(say('MERN is 7 months.'));
    await inbound('fees and duration of MERN?').expect(200);
    await settle();

    const second = mockCreate.mock.calls[1][0];
    const toolResult = second.messages[second.messages.length - 1].content[0];
    expect(toolResult).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1' });
    expect(toolResult.content).toContain('7 Months');
    expect(toolResult.content).not.toMatch(/45000|fees/i); // the model never sees fees
    expect(sentTexts()).toContain('MERN is 7 months.');
  });
});

describe('M3 tools', () => {
  it('book_demo moves the stage with an AI note, and refuses a full slot', async () => {
    const e = await makeEnquiry();
    const other = await makeEnquiry({ mobile: '9812345670' });
    const slot = await DemoSlot.create({ startsAt: new Date(Date.now() + 3 * 86400e3), seats: 1 });

    expect(await runTool('book_demo', { slotId: String(slot._id) }, { enquiryId: String(e._id), waId: WA })).toMatch(/^Booked/);
    const after = (await Enquiry.findById(e._id))!;
    expect(after.stage).toBe('demo_scheduled');
    expect(after.stageHistory[after.stageHistory.length - 1].note).toBe('by: AI assistant');

    expect(await runTool('book_demo', { slotId: String(slot._id) }, { enquiryId: String(other._id), waId: WA })).toMatch(/full or invalid/);
    expect(await runTool('book_demo', { slotId: 'not-an-id' }, { enquiryId: String(other._id), waId: WA })).toMatch(/full or invalid/);
  });

  it('handoff pauses the AI and alerts admins', async () => {
    const e = await makeEnquiry();
    await runTool('handoff_to_human', { reason: 'fee negotiation', summary: 'wants discount' }, { enquiryId: String(e._id), waId: WA });
    expect((await Enquiry.findById(e._id))!.whatsapp?.aiPaused).toBe(true);
    expect(await Notification.exists({ title: 'AI handed a WhatsApp chat to you' })).toBeTruthy();
  });

  it('get_faq answers only from the FAQ, and says so when it has nothing', async () => {
    await FaqEntry.create({ topic: 'address', question: 'Where are you?', answer: 'Sector 14, Gurugram' });
    expect(await runTool('get_faq', { query: 'where address' }, { enquiryId: 'x', waId: WA })).toContain('Sector 14');
    expect(await runTool('get_faq', { query: 'hostel facility' }, { enquiryId: 'x', waId: WA })).toMatch(/Not in the FAQ/);
  });
});

describe('M3 follow-ups (day 1/3/7)', () => {
  it('sends enquiry_followup after a day, and stops for good once they reply', async () => {
    const e = await makeEnquiry({ firstContact: { status: 'sent', sentAt: new Date(Date.now() - 25 * 3600e3), attempts: 1 } });
    await runEnquiryFollowUps();
    const templates = post.mock.calls.map((c) => c[1]).filter((d: any) => d?.type === 'template');
    expect(templates.map((t: any) => t.template.name)).toEqual(['enquiry_followup']);
    expect((await Enquiry.findById(e._id))!.whatsapp?.followUpsSent).toBe(1);

    await runEnquiryFollowUps(); // day 3 not due yet
    expect((await Enquiry.findById(e._id))!.whatsapp?.followUpsSent).toBe(1);

    await MessageLog.create({ channel: 'whatsapp', direction: 'inbound', to: 'us', preview: 'ok', status: 'received', enquiryId: e._id });
    await Enquiry.updateOne({ _id: e._id }, { 'firstContact.sentAt': new Date(Date.now() - 4 * 86400e3) });
    await runEnquiryFollowUps();
    expect((await Enquiry.findById(e._id))!.whatsapp?.followUpsSent).toBe(3);
  });

  it('never follows up a DND enquiry', async () => {
    await makeEnquiry({ doNotDisturb: true, firstContact: { status: 'sent', sentAt: new Date(Date.now() - 2 * 86400e3), attempts: 1 } });
    await runEnquiryFollowUps();
    expect(post.mock.calls.filter((c) => c[1]?.type === 'template')).toHaveLength(0);
  });
});

describe('M3 admin API (/api/ai)', () => {
  it('admins manage the FAQ (no fee text allowed), slots and the AI switch; counsellors cannot', async () => {
    const { agent } = await login('admin@x.com', 'admin');
    await agent.post('/api/ai/faq').send({ topic: 'fees', question: 'Fee?', answer: 'The fee is ₹20,000' }).expect(400);
    await agent.post('/api/ai/faq').send({ topic: 'address', question: 'Where?', answer: 'Sector 14' }).expect(201);
    await agent.post('/api/ai/demo-slots').send({ startsAt: '2026-12-12T11:00:00+05:30', seats: 5 }).expect(201);
    const s = await agent.put('/api/ai/settings').send({ aiEnabled: false, aiMonthlyCapInr: 500 }).expect(200);
    expect(s.body.data).toMatchObject({ aiEnabled: false, aiMonthlyCapInr: 500 });
    expect((await agent.get('/api/ai/usage').expect(200)).body.data.totalInr).toBe(0);

    const { agent: counsellor } = await login('c@x.com', 'counsellor');
    await counsellor.get('/api/ai/faq').expect(403);
  });

  it('hand back clears the pause; a counsellor only for their own enquiry', async () => {
    const { agent: counsellor, user } = await login('c@x.com', 'counsellor');
    const mine = await makeEnquiry({ owner: user._id, 'whatsapp.aiPaused': true });
    const theirs = await makeEnquiry({ mobile: '9812345670', 'whatsapp.aiPaused': true });
    await counsellor.patch(`/api/ai/handback/${mine._id}`).expect(200);
    await counsellor.patch(`/api/ai/handback/${theirs._id}`).expect(404);
    expect((await Enquiry.findById(mine._id))!.whatsapp?.aiPaused).toBe(false);
    expect((await Enquiry.findById(theirs._id))!.whatsapp?.aiPaused).toBe(true);
  });
});
