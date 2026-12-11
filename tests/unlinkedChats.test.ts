import { TEST_APP_SECRET, TEST_PHONE_NUMBER_ID } from './setup/whatsappEnv';
import crypto from 'crypto';
import request from 'supertest';
import axios from 'axios';
import app from '../src/app';
import User from '../src/models/User';
import Enquiry from '../src/models/Enquiry';
import MessageLog from '../src/models/MessageLog';
import Notification from '../src/models/Notification';
import WhatsAppSettings from '../src/models/WhatsAppSettings';
import WhatsAppTemplate from '../src/models/WhatsAppTemplate';
import IntegrationState from '../src/models/IntegrationState';
import transporter from '../src/config/email';
import { seedTemplates } from '../src/services/whatsappTemplateService';
import { sendEmail } from '../src/services/emailService';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

const FOREIGN = '447700900123'; // a UK number: never becomes an enquiry

beforeAll(connectTestDB);
afterAll(disconnectTestDB);

let post: jest.SpyInstance;
beforeEach(async () => {
  jest.spyOn(transporter, 'sendMail').mockResolvedValue({} as any);
  post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { messages: [{ id: 'wamid.out' }] } });
  await WhatsAppSettings.create({ key: 'default', enabled: true, adminAlertNumbers: [] });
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

const sign = (body: string) => `sha256=${crypto.createHmac('sha256', TEST_APP_SECRET).update(body).digest('hex')}`;
let n = 0;
const inbound = (message: Record<string, unknown>, from = FOREIGN, contacts: unknown[] = []) => {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: TEST_PHONE_NUMBER_ID },
      contacts,
      messages: [{ from, id: `wamid.unl-${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
    } }] }],
  });
  return request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
};
// What Meta sends for a message type the Cloud API can't deliver.
const unsupported = () => inbound({
  type: 'unsupported',
  errors: [{ code: 131051, title: 'Message type unknown', message: 'Message type unknown', error_data: { details: 'Message type is currently not supported.' } }],
});

describe('an "unsupported" message from a number not in the CRM', () => {
  it('is explained in plain words, keeps Meta\'s reason, and the notification opens it in the desk', async () => {
    await login('admin@example.com', 'admin');
    await unsupported().expect(200);

    const log = await MessageLog.findOne({ direction: 'inbound' });
    expect(log!.preview).toMatch(/can't show here/);
    expect(log!.error).toBe('Meta 131051: Message type unknown: Message type is currently not supported.');
    const note = await Notification.findOne({ title: /New WhatsApp message/ });
    expect(note!.link).toBe(`/admin/crm/whatsapp?wa=${FOREIGN}`);
  });

  it('shows under "Not in the CRM" for admins, with the full number, and the thread opens', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    await unsupported().expect(200);
    await inbound({ type: 'text', text: { body: 'Hello, course details please' } }, FOREIGN, [{ wa_id: FOREIGN, profile: { name: 'Sam' } }]).expect(200);

    const list = await agent.get('/api/enquiries/whatsapp-unlinked').expect(200);
    expect(list.body.data.chats).toEqual([
      expect.objectContaining({ waId: FOREIGN, profileName: 'Sam', count: 2, lastPreview: 'Hello, course details please', windowOpen: true }),
    ]);

    const thread = await agent.get(`/api/enquiries/whatsapp-unlinked/${FOREIGN}`).expect(200);
    expect(thread.body.data.messages.map((m: any) => m.direction)).toEqual(['inbound', 'inbound']);
    expect(thread.body.data.messages[0].error).toMatch(/131051/);
    expect(thread.body.data.window.open).toBe(true);
  });

  it('admins can reply while the 24-hour window is open', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    await inbound({ type: 'text', text: { body: 'hi' } }).expect(200);
    post.mockClear();

    await agent.post(`/api/enquiries/whatsapp-unlinked/${FOREIGN}/reply`).send({ text: 'Hi! How can we help?' }).expect(201);
    const sent = post.mock.calls.filter(([url]) => String(url).includes('graph.facebook.com')).map(([, d]) => d);
    expect(sent).toEqual([expect.objectContaining({ to: FOREIGN, type: 'text' })]);
  });

  it('counsellors cannot see these chats', async () => {
    const { agent } = await login('c@example.com', 'counsellor');
    await agent.get('/api/enquiries/whatsapp-unlinked').expect(403);
  });

  it('an Indian number that has an enquiry is not listed (it is in the normal inbox)', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    await Enquiry.create({ name: 'Rahul', course: 'Python', mobile: '9812345678', source: 'website', stage: 'new_enquiry', owner: user._id, createdBy: user._id });
    await inbound({ type: 'unsupported' }, '919812345678').expect(200);
    expect((await agent.get('/api/enquiries/whatsapp-unlinked')).body.data.chats).toEqual([]);
  });
});

describe('email login broken', () => {
  it('alerts the admins once a day when Gmail rejects the login', async () => {
    await login('admin@example.com', 'admin');
    jest.restoreAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(transporter, 'sendMail').mockRejectedValue(
      Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted.'), { responseCode: 535 })
    );

    expect(await sendEmail({ to: 'a@example.com', subject: 'Receipt', html: '<p>x</p>' })).toBe(false);
    expect(await sendEmail({ to: 'b@example.com', subject: 'Receipt', html: '<p>x</p>' })).toBe(false);

    const alerts = await Notification.find({ title: /Emails are not being sent/ });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].message).toMatch(/SMTP_PASS in Render/);
    expect((await IntegrationState.read('email')).lastLoginAlertAt).toBeTruthy();
  });

  it('does not alert for other failures', async () => {
    await login('admin@example.com', 'admin');
    jest.restoreAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(transporter, 'sendMail').mockRejectedValue(new Error('Recipient address rejected'));
    await sendEmail({ to: 'a@example.com', subject: 'x', html: 'x' });
    expect(await Notification.countDocuments({ title: /Emails are not being sent/ })).toBe(0);
  });
});
