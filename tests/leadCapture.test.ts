import { FORWARDER_TOKEN } from './setup/leadCaptureEnv';
import { TEST_APP_SECRET, TEST_PHONE_NUMBER_ID } from './setup/whatsappEnv';
import crypto from 'crypto';
import request from 'supertest';
import axios from 'axios';
import app from '../src/app';
import User from '../src/models/User';
import Student from '../src/models/Student';
import Enquiry from '../src/models/Enquiry';
import Notification from '../src/models/Notification';
import MessageLog from '../src/models/MessageLog';
import InboundLead from '../src/models/InboundLead';
import WhatsAppContact from '../src/models/WhatsAppContact';
import WhatsAppTemplate from '../src/models/WhatsAppTemplate';
import WhatsAppSettings, { DEFAULT_JUSTDIAL_CATEGORY_MAP } from '../src/models/WhatsAppSettings';
import transporter from '../src/config/email';
import * as parsers from '../src/justdial/parsers';
import { seedTemplates } from '../src/services/whatsappTemplateService';
import {
  chooseFirstTemplate,
  displayName,
  sendFirstContact,
  sweepFirstContacts,
} from '../src/services/enquiryIntake';
import { alertMissingSms, ingestJustdialEmail, ingestJustdialSms, isJustdialSender, namesMatch } from '../src/services/justdialIntake';
import { extractBody, pollJustdialEmails } from '../src/services/gmailWatcher';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

const MOBILE = '9812345678';
const WA = '919812345678';
const STAFF = '918766367815';
const JD_SENDER_SETTING = 'JUSTDL'; // test value; the real ID comes from Rohan's samples

beforeAll(connectTestDB);
afterAll(disconnectTestDB);

let post: jest.SpyInstance;
let n = 0;
beforeEach(async () => {
  jest.spyOn(transporter, 'sendMail').mockResolvedValue({} as any);
  post = jest.spyOn(axios, 'post').mockImplementation(async (url: string) => {
    if (url.includes('oauth2.googleapis.com')) return { data: { access_token: 'gmail-access', expires_in: 3600 } };
    return { data: { messages: [{ id: `wamid.out-${++n}` }] } };
  });
  await WhatsAppSettings.create({
    key: 'default',
    enabled: true,
    adminAlertNumbers: [STAFF],
    justdialSmsSenders: [JD_SENDER_SETTING],
  });
  await seedTemplates();
  await WhatsAppTemplate.updateMany({}, { status: 'APPROVED' });
  await User.create({ email: 'admin@example.com', password: 'Password123', role: 'admin', name: 'Admin' });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await clearTestDB();
});

// ------------------------------------------------------------- helpers

const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};

const whatsappCalls = () => post.mock.calls.filter(([url]) => String(url).includes('graph.facebook.com'));
const templateSendsTo = (to: string) =>
  whatsappCalls().filter(([, data]) => data?.type === 'template' && data?.to === to).map(([, data]) => data);

const parsedSms = (overrides: Record<string, unknown> = {}) =>
  jest.spyOn(parsers, 'parseJustdialSms').mockReturnValue({
    ok: true,
    lead: { name: 'RAHUL SHARMA', mobile: MOBILE, category: 'Data Analysis Training Centres', ...overrides },
  });
const parsedEmail = (overrides: Record<string, unknown> = {}) =>
  jest.spyOn(parsers, 'parseJustdialEmail').mockReturnValue({
    ok: true,
    lead: { name: 'Rahul Sharma', category: 'Data Analysis Training Centres', area: 'Sector 14, Gurugram', ...overrides },
  });

const postSms = (body: Record<string, unknown>, headers: Record<string, string> = { 'X-Forwarder-Token': FORWARDER_TOKEN }) =>
  request(app).post('/api/inbound/sms').set(headers).send(body);

const sign = (body: string) => `sha256=${crypto.createHmac('sha256', TEST_APP_SECRET).update(body).digest('hex')}`;
const postWhatsApp = (message: Record<string, unknown>, from = WA, name = 'Priya') => {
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

// ---------------------------------------------------------- pure logic

describe('first-template choice', () => {
  const settings = { justdialCategoryMap: DEFAULT_JUSTDIAL_CATEGORY_MAP };
  const jd = (category?: string) =>
    chooseFirstTemplate({ name: 'RAHUL SHARMA', course: 'Not decided', source: 'justdial', sourceDetails: { justdialCategory: category } } as any, settings);

  it.each([
    ['Data Analysis Training Centres', 'Data Analytics'],
    ['Ms Excel Training Institutes', 'Excel / Power BI'],
    ['Artificial Intelligence Training Centres', 'AI'],
    ['Computer Coding Classes', 'Python / MERN'],
    ['  data analysis training centres ', 'Data Analytics'],
  ])('Justdial "%s" → specific template for %s', (category, course) => {
    expect(jd(category)).toEqual({ templateName: 'course_enquiry_specific', params: ['Rahul Sharma', course] });
  });

  it('a generic Justdial category gets the generic template naming the category', () => {
    expect(jd('Computer Training Institutes')).toEqual({
      templateName: 'course_enquiry_generic',
      params: ['Rahul Sharma', 'Computer Training Institutes'],
    });
  });

  it('website: a named course → specific; "Other"/"Free Career Counseling" → website generic', () => {
    const web = (course: string) => chooseFirstTemplate({ name: 'Asha', course, source: 'website' } as any, settings);
    expect(web('Data Analytics with Python')).toEqual({ templateName: 'course_enquiry_specific', params: ['Asha', 'Data Analytics with Python'] });
    expect(web('Other')!.templateName).toBe('website_enquiry_generic');
    expect(web('Free Career Counseling')!.templateName).toBe('website_enquiry_generic');
  });

  it('WhatsApp-initiated and staff-typed enquiries get no template', () => {
    expect(chooseFirstTemplate({ name: 'A', course: 'x', source: 'whatsapp' } as any, settings)).toBeNull();
    expect(chooseFirstTemplate({ name: 'A', course: 'x', source: 'offline_marketing' } as any, settings)).toBeNull();
  });

  it('tidies shouted names but leaves normal ones alone', () => {
    expect(displayName('RAHUL SHARMA')).toBe('Rahul Sharma');
    expect(displayName('rahul')).toBe('Rahul');
    expect(displayName('McDonald Singh')).toBe('McDonald Singh');
  });
});

describe('matching helpers', () => {
  it.each([['VM-JUSTDL'], ['AD-JUSTDL'], ['JUSTDL'], ['jm-justdl'], ['VM-JUSTDL-S']])('sender %s is Justdial', (s) =>
    expect(isJustdialSender(s, ['JUSTDL'])).toBe(true)
  );
  it.each([['VM-HDFCBK'], ['+919999999999'], [''], ['JUSTDLX']])('sender %s is not', (s) =>
    expect(isJustdialSender(s, ['JUSTDL'])).toBe(false)
  );
  it('no configured senders = nothing is Justdial', () => expect(isJustdialSender('VM-JUSTDL', [])).toBe(false));

  it('matches names across channels, tolerating case, punctuation and truncation', () => {
    expect(namesMatch('RAHUL SHARMA', 'Rahul Sharma')).toBe(true);
    expect(namesMatch('Rahul', 'Rahul Sharma')).toBe(true);
    expect(namesMatch('Rahul S.', 'rahul s')).toBe(true);
    expect(namesMatch('Rahul Sharma', 'Rohit Sharma')).toBe(false);
    expect(namesMatch('Rahul Sharma', 'Rahul Verma')).toBe(false);
    expect(namesMatch('', 'Rahul')).toBe(false);
  });
});

// ------------------------------------------------------- website leads

describe('website enquiry → first WhatsApp template', () => {
  const lead = { name: 'Asha Verma', phone: `+91 ${MOBILE}`, email: 'asha@example.com', courseInterested: 'Data Analytics with Python', source: 'popup' };

  it('sends the specific template and the staff alert well within 60 seconds', async () => {
    const started = Date.now();
    expect((await request(app).post('/api/leads').send(lead)).status).toBe(201);
    const enquiry = await waitFor(() => Enquiry.findOne({ mobile: MOBILE, 'firstContact.status': 'sent' }));
    expect(Date.now() - started).toBeLessThan(60_000);

    expect(enquiry.source).toBe('website');
    expect(templateSendsTo(WA)).toHaveLength(1);
    expect(templateSendsTo(WA)[0].template.name).toBe('course_enquiry_specific');
    expect(templateSendsTo(WA)[0].template.components[0].parameters.map((p: any) => p.text)).toEqual(['Asha Verma', 'Data Analytics with Python']);
    expect(enquiry.firstContact!.messageId).toMatch(/^wamid\./);

    await waitFor(async () => templateSendsTo(STAFF).length === 1);
    expect(templateSendsTo(STAFF)[0].template.name).toBe('staff_new_enquiry_alert');
  });

  it('a repeat lead from the same mobile creates no second card and no second message', async () => {
    await request(app).post('/api/leads').send(lead);
    await waitFor(() => Enquiry.findOne({ 'firstContact.status': 'sent' }));
    await request(app).post('/api/leads').send({ ...lead, courseInterested: 'SQL' });
    await new Promise((r) => setTimeout(r, 300));
    expect(await Enquiry.countDocuments()).toBe(1);
    expect(templateSendsTo(WA)).toHaveLength(1);
  });

  it('a number that opted out gets nothing, even as a brand-new enquiry', async () => {
    await WhatsAppContact.create({ waId: WA, mobile: MOBILE, optedOut: true });
    await request(app).post('/api/leads').send(lead);
    const enquiry = await waitFor(() => Enquiry.findOne({ 'firstContact.status': 'skipped' }));
    expect(enquiry.firstContact!.reason).toBe('dnd');
    expect(templateSendsTo(WA)).toHaveLength(0);
  });

  it('master switch off: recorded as failed and never sent later by the sweeper', async () => {
    await WhatsAppSettings.updateOne({ key: 'default' }, { enabled: false });
    await request(app).post('/api/leads').send(lead);
    const enquiry = await waitFor(() => Enquiry.findOne({ 'firstContact.status': 'failed' }));
    expect(enquiry.firstContact!.reason).toMatch(/disabled/);
    await WhatsAppSettings.updateOne({ key: 'default' }, { enabled: true });
    await sweepFirstContacts();
    expect(templateSendsTo(WA)).toHaveLength(0);
  });

  it('"automatic first message" off: the enquiry is created, nothing is sent', async () => {
    await WhatsAppSettings.updateOne({ key: 'default' }, { autoFirstContact: false });
    await request(app).post('/api/leads').send(lead);
    await waitFor(() => Enquiry.findOne({ 'firstContact.status': 'skipped' }));
    expect(templateSendsTo(WA)).toHaveLength(0);
  });
});

describe('first-contact delivery guarantees', () => {
  const queued = (minutesAgo = 0) =>
    Enquiry.create({
      name: 'Asha',
      course: 'SQL',
      mobile: MOBILE,
      source: 'website',
      stage: 'new_enquiry',
      owner: new (require('mongoose').Types.ObjectId)(),
      createdBy: new (require('mongoose').Types.ObjectId)(),
      firstContact: {
        status: 'pending',
        templateName: 'course_enquiry_specific',
        params: ['Asha', 'SQL'],
        queuedAt: new Date(Date.now() - minutesAgo * 60_000),
        attempts: 0,
      },
    });

  it('two concurrent senders send exactly one message', async () => {
    const e = await queued();
    await Promise.all([sendFirstContact(e._id), sendFirstContact(e._id), sendFirstContact(e._id)]);
    expect(templateSendsTo(WA)).toHaveLength(1);
    expect((await Enquiry.findById(e._id))!.firstContact!.status).toBe('sent');
  });

  it('a transient Meta error is retried by the sweeper', async () => {
    const e = await queued();
    post.mockRejectedValueOnce({ response: { data: { error: { code: 2, message: 'Service temporarily unavailable' } } } });
    await sendFirstContact(e._id);
    expect((await Enquiry.findById(e._id))!.firstContact!.status).toBe('pending');
    await sweepFirstContacts();
    expect((await Enquiry.findById(e._id))!.firstContact!.status).toBe('sent');
  });

  it('anything still unsent after 30 minutes is marked failed, not sent late', async () => {
    const e = await queued(31);
    await sweepFirstContacts();
    expect((await Enquiry.findById(e._id))!.firstContact).toMatchObject({ status: 'failed', reason: 'not sent within 30 minutes' });
    expect(templateSendsTo(WA)).toHaveLength(0);
  });
});

// ------------------------------------------------------- SMS forwarder

describe('POST /api/inbound/sms', () => {
  it('rejects a wrong or missing token, and ignores a token in the query string', async () => {
    expect((await postSms({ from: 'VM-JUSTDL', message: 'x' }, {})).status).toBe(401);
    expect((await postSms({ from: 'VM-JUSTDL', message: 'x' }, { 'X-Forwarder-Token': 'nope' })).status).toBe(401);
    const viaQuery = await request(app).post(`/api/inbound/sms?token=${FORWARDER_TOKEN}`).send({ from: 'VM-JUSTDL', message: 'x' });
    expect(viaQuery.status).toBe(401);
  });

  it('accepts the token as a Bearer header or body field too', async () => {
    expect((await postSms({ from: 'VM-HDFCBK', message: 'x' }, { Authorization: `Bearer ${FORWARDER_TOKEN}` })).status).toBe(200);
    expect((await postSms({ from: 'VM-HDFCBK', message: 'x', token: FORWARDER_TOKEN }, {})).status).toBe(200);
  });

  it('never stores an SMS from anyone but Justdial', async () => {
    const res = await postSms({ from: 'VM-HDFCBK', message: 'Your OTP is 123456' });
    expect(res.status).toBe(200);
    expect(res.body.stored).toBe(false);
    expect(await InboundLead.countDocuments()).toBe(0);
    expect(JSON.stringify(await Notification.find())).not.toContain('123456');
  });

  it('stores an unreadable Justdial SMS raw and alerts admins with its text (parsers pending samples)', async () => {
    const res = await postSms({ from: 'VM-JUSTDL', message: 'some justdial lead text' });
    expect(res.body).toMatchObject({ stored: true, status: 'stored_unparsed' });
    const stored = await InboundLead.findOne();
    expect(stored).toMatchObject({ channel: 'sms', parseStatus: 'failed', rawText: 'some justdial lead text', sender: 'VM-JUSTDL' });
    expect((await Notification.findOne({ title: /Justdial SMS needs a person/ }))!.message).toContain('some justdial lead text');
    expect(await Enquiry.countDocuments()).toBe(0);
    expect(whatsappCalls()).toHaveLength(0);
  });

  it('a retried delivery of the same SMS is stored once', async () => {
    await postSms({ from: 'VM-JUSTDL', message: 'same text' });
    const again = await postSms({ from: 'VM-JUSTDL', message: 'same text' });
    expect(again.body.status).toBe('duplicate');
    expect(await InboundLead.countDocuments()).toBe(1);
  });

  it('a parsed Justdial SMS creates the enquiry and sends the mapped template', async () => {
    parsedSms();
    const res = await postSms({ sender: 'VM-JUSTDL', text: 'raw', timestamp: String(Date.now()) });
    expect(res.body.status).toBe('parsed');
    const enquiry = await Enquiry.findOne({ mobile: MOBILE });
    expect(enquiry).toMatchObject({ name: 'Rahul Sharma', course: 'Data Analytics', source: 'justdial', stage: 'new_enquiry' });
    expect(enquiry!.sourceDetails).toMatchObject({ leadChannel: 'sms', justdialCategory: 'Data Analysis Training Centres' });
    expect(enquiry!.firstContact!.status).toBe('sent');
    expect(templateSendsTo(WA)[0].template).toMatchObject({ name: 'course_enquiry_specific' });
    expect(String((await InboundLead.findOne())!.enquiryId)).toBe(String(enquiry!._id));
  });

  it('a generic-category SMS gets the generic template', async () => {
    parsedSms({ category: 'Computer Training Institutes' });
    await postSms({ from: 'VM-JUSTDL', message: 'raw' });
    expect(templateSendsTo(WA)[0].template.name).toBe('course_enquiry_generic');
    expect((await Enquiry.findOne())!.course).toBe('Not decided');
  });

  it('respects the duplicate guard for an already-active enquiry', async () => {
    parsedSms();
    await postSms({ from: 'VM-JUSTDL', message: 'first' });
    await postSms({ from: 'VM-JUSTDL', message: 'second enquiry, different text' });
    expect(await Enquiry.countDocuments()).toBe(1);
    expect(templateSendsTo(WA)).toHaveLength(1);
    expect(await Notification.countDocuments({ title: 'Repeat Justdial enquiry' })).toBe(1);
  });
});

// ------------------------------------------------------ email + merge

describe('Justdial email + SMS merge', () => {
  it('email first, then SMS 10 minutes later: one enquiry, enriched with the email details', async () => {
    parsedEmail();
    parsedSms();
    await ingestJustdialEmail({ gmailId: 'g1', subject: 's', text: 't', receivedAt: new Date(Date.now() - 10 * 60_000) });
    await ingestJustdialSms({ sender: 'VM-JUSTDL', text: 'raw' });
    const enquiry = await Enquiry.findOne();
    expect(enquiry!.sourceDetails).toMatchObject({ leadChannel: 'sms+email', area: 'Sector 14, Gurugram' });
    const [email, sms] = [await InboundLead.findOne({ channel: 'email' }), await InboundLead.findOne({ channel: 'sms' })];
    expect(String(email!.mergedWith)).toBe(String(sms!._id));
    expect(String(email!.enquiryId)).toBe(String(enquiry!._id));
  });

  it('SMS first, then email: the email enriches the existing enquiry', async () => {
    parsedSms();
    parsedEmail({ area: 'DLF Phase 3' });
    await ingestJustdialSms({ sender: 'VM-JUSTDL', text: 'raw' });
    await ingestJustdialEmail({ gmailId: 'g2', subject: 's', text: 't', receivedAt: new Date() });
    expect((await Enquiry.findOne())!.sourceDetails).toMatchObject({ leadChannel: 'sms+email', area: 'DLF Phase 3' });
    expect(await Enquiry.countDocuments()).toBe(1);
  });

  it('does not merge a different person, or the same name outside the 30-minute window', async () => {
    parsedSms();
    parsedEmail({ name: 'Rohit Sharma' });
    await ingestJustdialEmail({ gmailId: 'g3', subject: 's', text: 't', receivedAt: new Date() });
    parsedEmail();
    await ingestJustdialEmail({ gmailId: 'g4', subject: 's', text: 't', receivedAt: new Date(Date.now() - 45 * 60_000) });
    await ingestJustdialSms({ sender: 'VM-JUSTDL', text: 'raw' });
    expect(await InboundLead.countDocuments({ channel: 'email', mergedWith: { $exists: true } })).toBe(0);
  });

  it('an email with no SMS after 30 minutes alerts admins and staff once', async () => {
    parsedEmail();
    await ingestJustdialEmail({ gmailId: 'g5', subject: 's', text: 't', receivedAt: new Date(Date.now() - 31 * 60_000) });
    expect(await alertMissingSms()).toBe(1);
    expect(await alertMissingSms()).toBe(0);
    expect(await Notification.countDocuments({ title: /SMS missing/ })).toBe(1);
    expect(templateSendsTo(STAFF).map((d) => d.template.components[0].parameters[2].text)).toEqual(['Justdial email only']);
  });

  it('an email less than 30 minutes old is not alerted yet', async () => {
    parsedEmail();
    await ingestJustdialEmail({ gmailId: 'g6', subject: 's', text: 't', receivedAt: new Date(Date.now() - 5 * 60_000) });
    expect(await alertMissingSms()).toBe(0);
  });
});

// ------------------------------------------------------- gmail watcher

describe('Gmail watcher', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const message = (id: string, from = 'Justdial <instantemail@justdial.com>') => ({
    id,
    internalDate: String(Date.now()),
    payload: {
      headers: [
        { name: 'From', value: from },
        { name: 'Subject', value: `Enquiry ${id}` },
      ],
      mimeType: 'multipart/alternative',
      parts: [{ mimeType: 'text/plain', body: { data: b64(`body of ${id}`) } }],
    },
  });

  const mockGmail = (ids: string[], fromFor: (id: string) => string = () => 'Justdial <instantemail@justdial.com>') =>
    jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/messages?')) return { data: { messages: ids.map((id) => ({ id })) } };
      const id = url.split('/messages/')[1].split('?')[0];
      return { data: message(id, fromFor(id)) };
    });

  it('only asks Gmail for Justdial mail, imports each email once, read-only', async () => {
    const get = mockGmail(['m1', 'm2']);
    expect((await pollJustdialEmails()).imported).toBe(2);
    expect(decodeURIComponent(String(get.mock.calls[0][0]))).toContain('from:instantemail@justdial.com');
    const stored = await InboundLead.find({ channel: 'email' }).sort({ externalId: 1 });
    expect(stored.map((s) => s.externalId)).toEqual(['gmail:m1', 'gmail:m2']);
    expect(stored[0].rawText).toBe('body of m1');

    expect((await pollJustdialEmails()).imported).toBe(0);
    // No write calls to Gmail: the only POST is the OAuth token refresh.
    expect(post.mock.calls.filter(([url]) => String(url).includes('gmail.googleapis.com'))).toHaveLength(0);
  });

  it('skips anything not actually from Justdial', async () => {
    mockGmail(['m1'], () => 'Someone <someone@example.com>');
    expect((await pollJustdialEmails()).imported).toBe(0);
    expect(await InboundLead.countDocuments()).toBe(0);
  });

  it('falls back to the HTML part when there is no plain text', () => {
    const payload = { mimeType: 'text/html', body: { data: b64('<p>Name: <b>Asha</b></p>') } };
    expect(extractBody(payload)).toBe('Name: Asha');
  });
});

// ------------------------------------------------ WhatsApp-initiated chats

describe('someone messages our WhatsApp number first', () => {
  const interactiveSends = () => whatsappCalls().filter(([, d]) => d?.type === 'interactive').map(([, d]) => d);

  it('creates a whatsapp enquiry and replies at once with a course picker', async () => {
    const res = await postWhatsApp({ id: 'wamid.in-1', type: 'text', text: { body: 'Hi, I want to know about your courses' } });
    expect(res.status).toBe(200);
    const enquiry = await Enquiry.findOne({ mobile: MOBILE });
    expect(enquiry).toMatchObject({ source: 'whatsapp', name: 'Priya', course: 'Not decided' });
    expect(enquiry!.firstContact).toMatchObject({ status: 'sent', templateName: 'greeting (free-form)' });
    const [greeting] = interactiveSends();
    expect(greeting.to).toBe(WA);
    expect(greeting.interactive.action.sections[0].rows.map((r: any) => r.title)).toEqual([
      'Data Analytics',
      'Full Stack / MERN',
      'Python',
      'Excel / Power BI',
      'AI / Other',
    ]);
    expect(greeting.interactive.body.text).toMatch(/Webigeeks assistant/);
  });

  it('a second message does not create a second enquiry or greeting, and a picked course is saved', async () => {
    await postWhatsApp({ id: 'wamid.in-1', type: 'text', text: { body: 'hi' } });
    await postWhatsApp({
      id: 'wamid.in-2',
      type: 'interactive',
      interactive: { type: 'list_reply', list_reply: { id: 'course_0', title: 'Data Analytics' } },
    });
    expect(await Enquiry.countDocuments()).toBe(1);
    expect(interactiveSends()).toHaveLength(1);
    expect((await Enquiry.findOne())!.course).toBe('Data Analytics');
  });

  it('a course tap on a template button sets the course on a Justdial enquiry with none', async () => {
    parsedSms({ category: 'Computer Training Institutes' });
    await ingestJustdialSms({ sender: 'VM-JUSTDL', text: 'raw' });
    await postWhatsApp({ id: 'wamid.btn', type: 'button', button: { text: 'Python', payload: 'Python' } });
    expect((await Enquiry.findOne())!.course).toBe('Python');
  });

  it('an existing student messaging us does not become an enquiry', async () => {
    await Student.collection.insertOne({ studentContactNumber: `+91 ${MOBILE}`, fullName: 'Existing Student' });
    await postWhatsApp({ id: 'wamid.in-1', type: 'text', text: { body: 'class timing today?' } });
    expect(await Enquiry.countDocuments()).toBe(0);
    expect(interactiveSends()).toHaveLength(0);
  });

  it('an opted-out number saying hi again gets no enquiry and no reply', async () => {
    await WhatsAppContact.create({ waId: WA, mobile: MOBILE, optedOut: true });
    await postWhatsApp({ id: 'wamid.in-1', type: 'text', text: { body: 'hi' } });
    expect(await Enquiry.countDocuments()).toBe(0);
    expect(whatsappCalls()).toHaveLength(0);
  });

  it('a STOP as the very first message creates nothing', async () => {
    await postWhatsApp({ id: 'wamid.in-1', type: 'text', text: { body: 'STOP' } });
    expect(await Enquiry.countDocuments()).toBe(0);
    expect(whatsappCalls()).toHaveLength(0);
  });

  it("a foreign STOP never sets DND on an Indian enquiry that shares its last 10 digits, but blocks that foreign number", async () => {
    // UK 44 7700900123 ends in 7700900123, which looks like an Indian mobile.
    const admin = await User.findOne();
    const indian = await Enquiry.create({
      name: 'Someone Else',
      course: 'SQL',
      mobile: '7700900123',
      source: 'website',
      stage: 'new_enquiry',
      owner: admin!._id,
      createdBy: admin!._id,
    });
    await postWhatsApp({ id: 'wamid.uk-stop', type: 'text', text: { body: 'STOP' } }, '447700900123');
    expect((await Enquiry.findById(indian._id))!.doNotDisturb).toBe(false);
    expect((await WhatsAppContact.findOne({ waId: '447700900123' }))!.optedOut).toBe(true);
    const { sendFreeformText } = await import('../src/services/whatsappService');
    expect((await sendFreeformText('447700900123', 'hi')).reason).toBe('dnd');
  });

  it('a foreign number is not turned into an enquiry', async () => {
    await postWhatsApp({ id: 'wamid.in-1', type: 'text', text: { body: 'hello' } }, '447700900123');
    expect(await Enquiry.countDocuments()).toBe(0);
    expect(await Notification.countDocuments({ title: /New WhatsApp message/ })).toBe(1);
  });
});

// ---------------------------------------------------------------- admin

describe('admin: inbound leads + settings', () => {
  const admin = async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'admin@example.com', password: 'Password123' });
    return agent;
  };

  it('lists stored leads and reports intake status, admin-only', async () => {
    await postSms({ from: 'VM-JUSTDL', message: 'unreadable' });
    expect((await request(app).get('/api/inbound/leads')).status).toBe(401);
    const agent = await admin();
    const leads = await agent.get('/api/inbound/leads?parseStatus=failed');
    expect(leads.body.data).toHaveLength(1);
    const status = await agent.get('/api/inbound/status');
    expect(status.body.data).toMatchObject({ smsForwarderConfigured: true, gmailConfigured: true, justdialSmsSenders: ['JUSTDL'] });
    expect(JSON.stringify(status.body)).not.toContain(FORWARDER_TOKEN);
  });

  it('validates Justdial sender IDs and the category map', async () => {
    const agent = await admin();
    expect((await agent.put('/api/whatsapp/settings').send({ justdialSmsSenders: ['VM JUSTDL!'] })).status).toBe(400);
    const ok = await agent.put('/api/whatsapp/settings').send({
      justdialSmsSenders: ['JUSTDL', 'JDLEAD'],
      justdialCategoryMap: [{ category: 'Python Training Institutes', course: 'Python' }],
      autoFirstContact: false,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ justdialSmsSenders: ['JUSTDL', 'JDLEAD'], autoFirstContact: false });
  });
});

// Keep MessageLog import used (outbound rows are asserted indirectly above).
void MessageLog;
