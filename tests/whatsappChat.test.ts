import { TEST_APP_SECRET, TEST_PHONE_NUMBER_ID } from './setup/whatsappEnv';
import crypto from 'crypto';
import request from 'supertest';
import axios from 'axios';
import app from '../src/app';
import User from '../src/models/User';
import Enquiry from '../src/models/Enquiry';
import MessageLog from '../src/models/MessageLog';
import Notification from '../src/models/Notification';
import WhatsAppContact from '../src/models/WhatsAppContact';
import WhatsAppTemplate from '../src/models/WhatsAppTemplate';
import WhatsAppSettings from '../src/models/WhatsAppSettings';
import transporter from '../src/config/email';
import { seedTemplates } from '../src/services/whatsappTemplateService';
import { counsellorWillReply } from '../src/services/whatsappEnquiryHandler';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

const MOBILE = '9812345678';
const WA = '919812345678';

beforeAll(connectTestDB);
afterAll(disconnectTestDB);

let post: jest.SpyInstance;
let n = 0;
beforeEach(async () => {
  jest.spyOn(transporter, 'sendMail').mockResolvedValue({} as any);
  post = jest.spyOn(axios, 'post').mockImplementation(async () => ({ data: { messages: [{ id: `wamid.out-${++n}` }] } }));
  await WhatsAppSettings.create({ key: 'default', enabled: true, adminAlertNumbers: [] });
  await seedTemplates();
  await WhatsAppTemplate.updateMany({}, { status: 'APPROVED' });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await clearTestDB();
});

// ------------------------------------------------------------- helpers

const login = async (email: string, role: 'admin' | 'counsellor') => {
  const user = await User.create({ email, password: 'Password123', role, name: email.split('@')[0] });
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: 'Password123' });
  return { agent, user };
};

const makeEnquiry = (owner: unknown, overrides: Record<string, unknown> = {}) =>
  Enquiry.create({
    name: 'Rahul Sharma',
    course: 'Data Analytics',
    mobile: MOBILE,
    source: 'justdial',
    stage: 'new_enquiry',
    owner,
    createdBy: owner,
    ...overrides,
  });

const sign = (body: string) => `sha256=${crypto.createHmac('sha256', TEST_APP_SECRET).update(body).digest('hex')}`;
const inbound = (message: Record<string, unknown>, from = WA, name = 'Rahul') => {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba',
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: TEST_PHONE_NUMBER_ID },
              contacts: [{ wa_id: from, profile: { name } }],
              messages: [{ from, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
            },
          },
        ],
      },
    ],
  });
  return request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
};
let inId = 0;
const say = (text: string) => inbound({ id: `wamid.in-${++inId}`, type: 'text', text: { body: text } });
const tap = (button: string) => inbound({ id: `wamid.in-${++inId}`, type: 'button', button: { text: button, payload: button } });

const whatsappCalls = () => post.mock.calls.filter(([url]) => String(url).includes('graph.facebook.com')).map(([, d]) => d);

// ------------------------------------------------------------ the inbox

describe('inbox, thread and unread badge', () => {
  it('an inbound message shows in the thread, counts as unread, and opening it clears the badge', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);

    await say('What are the batch timings?');

    const unread = await agent.get('/api/enquiries/whatsapp-unread');
    expect(unread.body.data).toEqual({ total: 1, chats: 1 });

    const inbox = await agent.get('/api/enquiries/whatsapp-inbox');
    expect(inbox.body.data.chats).toHaveLength(1);
    expect(inbox.body.data.chats[0].whatsapp).toMatchObject({ unread: 1, lastMessagePreview: 'What are the batch timings?', lastMessageDirection: 'inbound' });

    const thread = await agent.get(`/api/enquiries/${enquiry._id}/whatsapp`);
    expect(thread.status).toBe(200);
    expect(thread.body.data.messages[0]).toMatchObject({ direction: 'inbound', preview: 'What are the batch timings?' });
    expect(thread.body.data.window.open).toBe(true);

    await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/read`);
    expect((await agent.get('/api/enquiries/whatsapp-unread')).body.data.total).toBe(0);
  });

  it('lists the thread newest first and pages back with "before"', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    const base = Date.now() - 60 * 60_000;
    for (let i = 0; i < 5; i++) {
      await MessageLog.create({
        channel: 'whatsapp',
        direction: i % 2 ? 'outbound' : 'inbound',
        to: i % 2 ? WA : 'business',
        from: i % 2 ? undefined : WA,
        preview: `m${i}`,
        status: i % 2 ? 'sent' : 'received',
        createdAt: new Date(base + i * 60_000),
      });
    }
    const page1 = await agent.get(`/api/enquiries/${enquiry._id}/whatsapp?limit=3`);
    expect(page1.body.data.messages.map((m: any) => m.preview)).toEqual(['m4', 'm3', 'm2']);
    expect(page1.body.data.hasMore).toBe(true);
    const oldest = page1.body.data.messages[2].createdAt;
    const page2 = await agent.get(`/api/enquiries/${enquiry._id}/whatsapp?limit=3&before=${encodeURIComponent(oldest)}`);
    expect(page2.body.data.messages.map((m: any) => m.preview)).toEqual(['m1', 'm0']);
    expect(page2.body.data.hasMore).toBe(false);
  });

  it("links a WhatsApp-initiated chat's first message to the enquiry it creates", async () => {
    const { agent } = await login('admin@example.com', 'admin');
    await say('Hi, I want to learn Python');
    const enquiry = await Enquiry.findOne({ mobile: MOBILE });
    expect(enquiry!.source).toBe('whatsapp');
    const thread = await agent.get(`/api/enquiries/${enquiry!._id}/whatsapp`);
    const directions = thread.body.data.messages.map((m: any) => m.direction);
    expect(directions).toEqual(['outbound', 'inbound']); // greeting, then their message
    expect(await MessageLog.countDocuments({ direction: 'inbound', enquiryId: enquiry!._id })).toBe(1);
    expect(thread.body.data.unread).toBe(1);
  });

  it("the owner's notification opens the chat", async () => {
    const { user } = await login('c1@example.com', 'counsellor');
    const enquiry = await makeEnquiry(user._id);
    await say('hello');
    const note = await Notification.findOne({ recipientId: user._id });
    expect(note!.link).toBe(`/counsellor/whatsapp?id=${enquiry._id}`);
  });
});

// ------------------------------------------------------------- replying

describe('replying', () => {
  it('inside the 24-hour window: free-form text goes out, records who sent it, and takes over from automatic replies', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await say('fees?');
    post.mockClear();

    const res = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/reply`).send({ text: 'Hi Rahul, the fee is shared at the demo.' });
    expect(res.status).toBe(201);
    expect(whatsappCalls()).toEqual([expect.objectContaining({ to: WA, type: 'text', text: { preview_url: false, body: 'Hi Rahul, the fee is shared at the demo.' } })]);

    const log = await MessageLog.findOne({ direction: 'outbound', providerMessageId: res.body.data.messageId });
    expect(String(log!.sentBy)).toBe(String(user._id));
    const fresh = await Enquiry.findById(enquiry._id);
    expect(fresh!.whatsapp!.humanTakeover!.active).toBe(true);
    expect(fresh!.whatsapp!.lastMessageDirection).toBe('outbound');

    const thread = await agent.get(`/api/enquiries/${enquiry._id}/whatsapp`);
    expect(thread.body.data.messages[0].sentBy).toMatchObject({ name: 'admin' });
  });

  it('outside the window: free-form is refused with a 409 and nothing is sent', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await WhatsAppContact.create({ waId: WA, mobile: MOBILE, lastInboundAt: new Date(Date.now() - 25 * 60 * 60_000) });
    const res = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/reply`).send({ text: 'hello?' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/template/);
    expect(whatsappCalls()).toHaveLength(0);
    expect((await agent.get(`/api/enquiries/${enquiry._id}/whatsapp`)).body.data.window.open).toBe(false);
  });

  it('a DND enquiry can never be messaged from the chat', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id, { doNotDisturb: true });
    await WhatsAppContact.create({ waId: WA, mobile: MOBILE, lastInboundAt: new Date() });
    expect((await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/reply`).send({ text: 'hi' })).status).toBe(409);
    const t = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/template`).send({ templateName: 'enquiry_followup', params: ['Rahul', '2 Dec 2026'] });
    expect(t.status).toBe(409);
    expect(whatsappCalls()).toHaveLength(0);
  });

  it('an empty reply is rejected', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    expect((await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/reply`).send({ text: '   ' })).status).toBe(422);
  });

  it('template picker: enquirer templates only, with suggested values; the send checks the value count', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id, { enquiryDate: new Date('2026-12-02T06:00:00Z') });

    const thread = await agent.get(`/api/enquiries/${enquiry._id}/whatsapp`);
    const names = thread.body.data.templates.map((t: any) => t.name);
    expect(names).toEqual(['enquiry_received', 'enquiry_received_course', 'enquiry_followup', 'website_enquiry_generic']);
    const course = thread.body.data.templates.find((t: any) => t.name === 'enquiry_received_course');
    expect(course.params).toEqual([
      { key: 'name', suggested: 'Rahul Sharma' },
      { key: 'course', suggested: 'Data Analytics' },
      { key: 'enquiry_date', suggested: '2 Dec 2026' },
    ]);

    const wrong = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/template`).send({ templateName: 'enquiry_received_course', params: ['Rahul'] });
    expect(wrong.status).toBe(400);
    const staff = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/template`).send({ templateName: 'staff_new_enquiry_alert', params: ['a', 'b', 'c', 'd'] });
    expect(staff.status).toBe(400);
    expect(whatsappCalls()).toHaveLength(0);

    const ok = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/template`).send({ templateName: 'enquiry_followup', params: ['Rahul', '2 Dec 2026'] });
    expect(ok.status).toBe(201);
    expect(whatsappCalls()[0]).toMatchObject({ to: WA, type: 'template', template: { name: 'enquiry_followup' } });
  });

  it('a template that is not approved is refused', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await WhatsAppTemplate.updateOne({ name: 'enquiry_followup' }, { status: 'PENDING' });
    const res = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/template`).send({ templateName: 'enquiry_followup', params: ['Rahul', '2 Dec 2026'] });
    expect(res.status).toBe(409);
  });

  it('with WhatsApp switched off, a reply answers 503 rather than pretending to send', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await WhatsAppContact.create({ waId: WA, mobile: MOBILE, lastInboundAt: new Date() });
    await WhatsAppSettings.updateOne({ key: 'default' }, { enabled: false });
    expect((await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/reply`).send({ text: 'hi' })).status).toBe(503);
  });
});

// ------------------------------------------------------------- takeover

describe('take over from automatic replies', () => {
  it('while taken over, "Get details" gets no automatic answer; handing back restores it', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);

    expect((await agent.patch(`/api/enquiries/${enquiry._id}/whatsapp/takeover`).send({ active: true })).status).toBe(200);
    await tap('Get details');
    expect(whatsappCalls()).toHaveLength(0);

    await agent.patch(`/api/enquiries/${enquiry._id}/whatsapp/takeover`).send({ active: false });
    await tap('Get details');
    expect(whatsappCalls().map((d: any) => d.text?.body)).toEqual([counsellorWillReply('Data Analytics')]);
  });
});

// --------------------------------------------------------------- access

describe('access', () => {
  it("a counsellor sees and replies to their own chats only; another counsellor's is a 404", async () => {
    const { agent: mine, user: me } = await login('c1@example.com', 'counsellor');
    const { user: other } = await login('c2@example.com', 'counsellor');
    const own = await makeEnquiry(me._id);
    const theirs = await makeEnquiry(other._id, { mobile: '9876500000' });
    await say('hello');

    const inbox = await mine.get('/api/enquiries/whatsapp-inbox');
    expect(inbox.body.data.chats.map((c: any) => String(c._id))).toEqual([String(own._id)]);
    expect((await mine.get(`/api/enquiries/${theirs._id}/whatsapp`)).status).toBe(404);
    expect((await mine.post(`/api/enquiries/${theirs._id}/whatsapp/reply`).send({ text: 'hi' })).status).toBe(404);
    expect((await mine.patch(`/api/enquiries/${theirs._id}/whatsapp/takeover`).send({ active: true })).status).toBe(404);
  });

  it('students and logged-out users get nothing', async () => {
    const enquiryOwner = await User.create({ email: 'a@example.com', password: 'Password123', role: 'admin' });
    const enquiry = await makeEnquiry(enquiryOwner._id);
    expect((await request(app).get(`/api/enquiries/${enquiry._id}/whatsapp`)).status).toBe(401);
    const student = request.agent(app);
    await student.post('/api/auth/register').send({ email: 's@example.com', password: 'Password123' });
    expect((await student.get('/api/enquiries/whatsapp-inbox')).status).toBe(403);
  });
});

// ---------------------------------------------------------- attachments

describe('photos and files', () => {
  const PDF = Buffer.from('%PDF-1.4 test brochure');
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);
  const open = () => WhatsAppContact.create({ waId: WA, mobile: MOBILE, lastInboundAt: new Date() });
  const uploads = () => post.mock.calls.filter(([url]) => String(url).endsWith('/media'));
  const sends = () => post.mock.calls.filter(([url]) => String(url).endsWith('/messages')).map(([, d]) => d);
  beforeEach(() => {
    post.mockImplementation(async (url: string) =>
      url.endsWith('/media') ? { data: { id: '777001' } } : { data: { messages: [{ id: `wamid.out-${++n}` }] } }
    );
  });

  it('sends a PDF with a caption, logs it and takes over the chat', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await open();
    const res = await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/attachment`).field('caption', 'Curriculum').attach('file', PDF, 'data analytics.pdf');
    expect(res.status).toBe(201);
    expect(uploads()).toHaveLength(1);
    expect(sends()).toEqual([expect.objectContaining({ to: WA, type: 'document', document: { id: '777001', caption: 'Curriculum', filename: 'data analytics.pdf' } })]);
    const thread = await agent.get(`/api/enquiries/${enquiry._id}/whatsapp`);
    expect(thread.body.data.messages[0].media).toMatchObject({ mimeType: 'application/pdf', filename: 'data analytics.pdf', caption: 'Curriculum' });
    expect(thread.body.data.humanTakeover.active).toBe(true);
  });

  it('sends a photo as an image', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await open();
    expect((await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/attachment`).attach('file', JPG, 'class.JPG')).status).toBe(201);
    expect(sends()[0]).toMatchObject({ type: 'image', image: { id: '777001' } });
  });

  it.each([
    ['a disguised file', Buffer.from('<html>hi</html>'), 'brochure.pdf'],
    ['an unsupported type', Buffer.from('MZ'), 'setup.exe'],
    ['an empty file', Buffer.alloc(0), 'a.txt'],
    ['a photo over 5 MB', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024)]), 'big.jpg'],
    ['a video over 16 MB', Buffer.concat([Buffer.from('\0\0\0\x18ftypmp42'), Buffer.alloc(16 * 1024 * 1024)]), 'big.mp4'],
  ])('refuses %s; nothing reaches WhatsApp', async (_label, buffer, name) => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await open();
    expect((await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/attachment`).attach('file', buffer, name)).status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it('outside the window, on DND, switched off, or for someone else\'s chat: the file never leaves our server', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const { agent: other } = await login('c2@example.com', 'counsellor');
    const enquiry = await makeEnquiry(user._id);
    const send = (a: typeof agent) => a.post(`/api/enquiries/${enquiry._id}/whatsapp/attachment`).attach('file', PDF, 'a.pdf');
    expect((await send(agent)).status).toBe(409); // no window
    await open();
    expect((await send(other)).status).toBe(404);
    await WhatsAppSettings.updateOne({ key: 'default' }, { enabled: false });
    expect((await send(agent)).status).toBe(503);
    await WhatsAppSettings.updateOne({ key: 'default' }, { enabled: true });
    await Enquiry.updateOne({ _id: enquiry._id }, { doNotDisturb: true });
    expect((await send(agent)).status).toBe(409);
    expect(post).not.toHaveBeenCalled();
  });

  it('a 30 MB PDF goes through, and no temporary file is left behind, sent or refused', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await open();
    const fsp = jest.requireActual('fs/promises');
    const os = jest.requireActual('os');
    const temp = async () => (await fsp.readdir(os.tmpdir())).filter((f: string) => /^[0-9a-f]{32}$/.test(f)).sort();
    const before = await temp();
    let uploaded = 0;
    post.mockImplementation(async (url: string, body: any) => {
      if (url.endsWith('/media')) {
        uploaded = (body.get('file') as Blob).size;
        return { data: { id: '777001' } };
      }
      return { data: { messages: [{ id: `wamid.out-${++n}` }] } };
    });
    const big = Buffer.concat([PDF, Buffer.alloc(30 * 1024 * 1024)]);
    const url = `/api/enquiries/${enquiry._id}/whatsapp/attachment`;
    expect((await agent.post(url).attach('file', big, 'big.pdf')).status).toBe(201);
    expect(uploaded).toBe(big.length);
    expect((await agent.post(url).attach('file', PDF, 'x.exe')).status).toBe(400);
    expect(await temp()).toEqual(before);
  });

  it('a failed upload is reported, not shown as sent', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await open();
    post.mockRejectedValue(new Error('network'));
    expect((await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/attachment`).attach('file', PDF, 'a.pdf')).status).toBe(502);
    expect(await MessageLog.countDocuments({ status: 'sent' })).toBe(0);
  });

  describe('opening a file the enquirer sent', () => {
    const { Readable } = jest.requireActual('stream');
    const receive = async (media: Record<string, unknown>, type = 'image') => {
      const { agent, user } = await login('admin@example.com', 'admin');
      const enquiry = await makeEnquiry(user._id);
      await inbound({ id: `wamid.in-${++inId}`, type, [type]: media });
      const log = await MessageLog.findOne({ direction: 'inbound' });
      return { agent, enquiry, url: `/api/enquiries/${enquiry._id}/whatsapp/media/${log!._id}` };
    };
    const meta = (url: string) =>
      jest.spyOn(axios, 'get').mockImplementation(async (u: string) =>
        u.includes('graph.facebook.com') ? { data: { url } } : { data: Readable.from([Buffer.from('bytes')]) }
      );

    it('streams it to the chat owner, and not to another counsellor or a logged-out visitor', async () => {
      const { agent, url } = await receive({ id: '555', mime_type: 'image/jpeg', caption: 'my marksheet' });
      const get = meta('https://lookaside.fbsbx.com/whatsapp/x');
      const res = await agent.get(url);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toMatch(/private/);
      get.mockClear();
      const { agent: other } = await login('c2@example.com', 'counsellor');
      expect((await other.get(url)).status).toBe(404);
      expect((await request(app).get(url)).status).toBe(401);
      expect(get).not.toHaveBeenCalled();
    });

    it('an HTML file only ever downloads, never opens as a page on our domain', async () => {
      const { agent, url } = await receive({ id: '556', mime_type: 'text/html', filename: 'x.html' }, 'document');
      meta('https://lookaside.fbsbx.com/whatsapp/x');
      const res = await agent.get(url);
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['content-disposition']).toMatch(/^attachment/);
    });

    it('never sends the access token to a host that is not Meta\'s', async () => {
      const { agent, url } = await receive({ id: '557', mime_type: 'image/png' });
      const get = meta('https://fbsbx.com.evil.example/x');
      expect((await agent.get(url)).status).toBe(502);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('an expired file gives a clear 404', async () => {
      const { agent, url } = await receive({ id: '558', mime_type: 'image/png' });
      jest.spyOn(axios, 'get').mockRejectedValue({ response: { status: 400 } });
      const res = await agent.get(url);
      expect(res.status).toBe(404);
      expect(res.body.message).toMatch(/no longer available/);
    });
  });

  it('a reply with a link asks WhatsApp for a link preview', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    const enquiry = await makeEnquiry(user._id);
    await open();
    await agent.post(`/api/enquiries/${enquiry._id}/whatsapp/reply`).send({ text: 'See https://webigeeks.com' });
    expect(sends()[0].text).toEqual({ preview_url: true, body: 'See https://webigeeks.com' });
  });
});

// ------------------------------------------------------------ rate limit

describe('chat polling has its own rate-limit budget', () => {
  // Limiters are skipped under NODE_ENV=test, so this pins the routing rule:
  // exactly the read-only polling GETs move to the per-session budget.
  const { isChatPoll } = jest.requireActual('../src/middleware/rateLimiter');
  const id = '64b7f0c2a1b2c3d4e5f60718';
  it.each([
    ['GET', '/enquiries/whatsapp-unread', true],
    ['GET', '/enquiries/whatsapp-inbox', true],
    ['GET', `/enquiries/${id}/whatsapp`, true],
    ['GET', '/notifications', true],
    ['POST', `/enquiries/${id}/whatsapp/reply`, false],
    ['POST', '/auth/login', false],
    ['GET', '/enquiries', false],
    ['GET', `/enquiries/${id}`, false],
  ])('%s %s → %s', (method, path, expected) => expect(isChatPoll({ method, path })).toBe(expected));
});
