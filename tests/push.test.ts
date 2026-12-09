import { TEST_APP_SECRET, TEST_PHONE_NUMBER_ID } from './setup/whatsappEnv';
import crypto from 'crypto';
import request from 'supertest';
import axios from 'axios';
import webpush from 'web-push';
import app from '../src/app';
import User from '../src/models/User';
import Enquiry from '../src/models/Enquiry';
import PushSubscription from '../src/models/PushSubscription';
import WhatsAppSettings from '../src/models/WhatsAppSettings';
import WhatsAppTemplate from '../src/models/WhatsAppTemplate';
import transporter from '../src/config/email';
import { seedTemplates } from '../src/services/whatsappTemplateService';
import { resetPushKeyCache } from '../src/services/pushService';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

const WA = '919812345678';

beforeAll(connectTestDB);
afterAll(disconnectTestDB);

let pushed: jest.SpyInstance;
beforeEach(async () => {
  resetPushKeyCache();
  jest.spyOn(transporter, 'sendMail').mockResolvedValue({} as any);
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { messages: [{ id: 'wamid.out' }] } });
  pushed = jest.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201 } as any);
  await WhatsAppSettings.create({ key: 'default', enabled: true, adminAlertNumbers: [] });
  await seedTemplates();
  await WhatsAppTemplate.updateMany({}, { status: 'APPROVED' });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await clearTestDB();
});

const login = async (email: string, role: 'admin' | 'counsellor' | 'student') => {
  const user = await User.create({ email, password: 'Password123', role, name: email.split('@')[0] });
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: 'Password123' });
  return { agent, user };
};

const subscription = (n: number) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`,
  keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` },
});

const sign = (body: string) => `sha256=${crypto.createHmac('sha256', TEST_APP_SECRET).update(body).digest('hex')}`;
let inId = 0;
const say = (text: string, from = WA) => {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: TEST_PHONE_NUMBER_ID },
      contacts: [{ wa_id: from, profile: { name: 'Arbaz' } }],
      messages: [{ from, id: `wamid.push-${++inId}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
    } }] }],
  });
  return request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
};

const payloads = () => pushed.mock.calls.map(([sub, data]) => ({ endpoint: sub.endpoint, ...JSON.parse(data) }));

describe('subscribing a device', () => {
  it('staff get a stable public key and can subscribe, check status and unsubscribe', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    const k1 = await agent.get('/api/push/public-key').expect(200);
    resetPushKeyCache(); // a restart must reuse the stored key, not make a new one
    const k2 = await agent.get('/api/push/public-key').expect(200);
    expect(k1.body.data.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(k2.body.data.publicKey).toBe(k1.body.data.publicKey);

    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201);
    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201); // same phone again: no duplicate
    expect((await agent.get('/api/push/status').expect(200)).body.data.devices).toBe(1);

    await agent.post('/api/push/unsubscribe').send({ endpoint: subscription(1).endpoint }).expect(200);
    expect((await agent.get('/api/push/status')).body.data.devices).toBe(0);
  });

  it('rejects junk subscriptions, logged-out callers and students', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    await agent.post('/api/push/subscribe').send({ endpoint: 'http://not-https.example/x', keys: { p256dh: 'a', auth: 'b' } }).expect(400);
    await agent.post('/api/push/subscribe').send({ endpoint: 'https://ok.example/x' }).expect(400);
    await request(app).post('/api/push/subscribe').send(subscription(1)).expect(401);
    const { agent: student } = await login('student@example.com', 'student');
    await student.post('/api/push/subscribe').send(subscription(2)).expect(403);
  });

  it('the test button reaches only my own devices', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    const { agent: other } = await login('other@example.com', 'admin');
    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201);
    await other.post('/api/push/subscribe').send(subscription(2)).expect(201);
    const res = await agent.post('/api/push/test').expect(200);
    expect(res.body.data.sent).toBe(1);
    expect(payloads().map((p) => p.endpoint)).toEqual([subscription(1).endpoint]);
  });
});

describe('a WhatsApp message arrives', () => {
  it('pushes the name and message to the admin, linking straight to that chat', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201);
    const enquiry = await Enquiry.create({ name: 'Arbaz Alam', course: 'Data Analytics', mobile: '9812345678', source: 'website', stage: 'new_enquiry', owner: user._id, createdBy: user._id });

    await say('Hi, I want the batch timings').expect(200);

    expect(payloads()).toEqual([
      {
        endpoint: subscription(1).endpoint,
        title: '💬 Arbaz Alam',
        body: 'Hi, I want the batch timings',
        url: `/admin/crm/whatsapp?id=${enquiry._id}`,
        tag: `wa-${WA}`,
      },
    ]);
  });

  it('a reply in an ongoing chat notifies too, and the counsellor who owns it gets their own link', async () => {
    const { agent: admin } = await login('admin@example.com', 'admin');
    const { agent: counsellor, user: c } = await login('c@example.com', 'counsellor');
    await admin.post('/api/push/subscribe').send(subscription(1)).expect(201);
    await counsellor.post('/api/push/subscribe').send(subscription(2)).expect(201);
    const enquiry = await Enquiry.create({ name: 'Arbaz Alam', course: 'Data Analytics', mobile: '9812345678', source: 'website', stage: 'new_enquiry', owner: c._id, createdBy: c._id });

    await say('hello').expect(200);
    await say('are you there?').expect(200);

    const urls = payloads().map((p) => `${p.endpoint.slice(-8)} ${p.url} ${p.body}`).sort();
    expect(urls).toEqual([
      `device-1 /admin/crm/whatsapp?id=${enquiry._id} are you there?`,
      `device-1 /admin/crm/whatsapp?id=${enquiry._id} hello`,
      `device-2 /counsellor/whatsapp?id=${enquiry._id} are you there?`,
      `device-2 /counsellor/whatsapp?id=${enquiry._id} hello`,
    ]);
  });

  it('a stranger messaging first (no enquiry yet) still notifies the admin', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201);
    await say('Hi, is this WebiGeeks?', '919876500000').expect(200);
    expect(payloads()).toHaveLength(1);
    expect(payloads()[0].body).toBe('Hi, is this WebiGeeks?');
    expect(payloads()[0].url).toMatch(/^\/admin\/crm\/whatsapp/);
  });

  it('a dead subscription (410) is removed, and a push failure never breaks the webhook', async () => {
    const { agent } = await login('admin@example.com', 'admin');
    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201);
    await agent.post('/api/push/subscribe').send(subscription(2)).expect(201);
    pushed.mockImplementation(async (sub: any) => {
      if (sub.endpoint.endsWith('device-1')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      throw Object.assign(new Error('push service down'), { statusCode: 503 });
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await say('hello').expect(200);

    expect(await PushSubscription.countDocuments({ endpoint: subscription(1).endpoint })).toBe(0);
    expect(await PushSubscription.countDocuments({ endpoint: subscription(2).endpoint })).toBe(1);
  });

  it('a STOP reply does not ping anyone', async () => {
    const { agent, user } = await login('admin@example.com', 'admin');
    await agent.post('/api/push/subscribe').send(subscription(1)).expect(201);
    await Enquiry.create({ name: 'Arbaz Alam', course: 'Data Analytics', mobile: '9812345678', source: 'website', stage: 'new_enquiry', owner: user._id, createdBy: user._id });
    await say('STOP').expect(200);
    expect(pushed).not.toHaveBeenCalled();
  });
});
