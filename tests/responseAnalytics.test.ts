import request from 'supertest';
import app from '../src/app';
import User from '../src/models/User';
import Enquiry from '../src/models/Enquiry';
import MessageLog from '../src/models/MessageLog';
import WhatsAppSettings from '../src/models/WhatsAppSettings';
import AiUsage from '../src/models/AiUsage';
import { monthKey } from '../src/services/aiBudget';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

beforeAll(connectTestDB);
afterAll(disconnectTestDB);
afterEach(clearTestDB);

const login = async (role: 'admin' | 'counsellor') => {
  const email = `${role}@x.com`;
  const user = await User.create({ email, password: 'Password123', role, name: role });
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: 'Password123' });
  return { agent, user };
};

let n = 0;
const enquiry = async (owner: unknown, source: string, createdAt: Date, extra: Record<string, unknown> = {}) => {
  const e = await Enquiry.create({ name: 'Test', course: 'MERN', mobile: `98765${String(++n).padStart(5, '0')}`, source, owner, createdBy: owner, ...extra });
  await Enquiry.collection.updateOne({ _id: e._id }, { $set: { createdAt } });
  return e;
};
const log = (enquiryId: unknown, direction: 'inbound' | 'outbound', createdAt: Date, extra: Record<string, unknown> = {}) =>
  MessageLog.collection.insertOne({
    channel: 'whatsapp', direction, to: 'x', preview: '', status: direction === 'inbound' ? 'received' : 'sent', enquiryId, createdAt, ...extra,
  });

describe('GET /api/analytics/response', () => {
  it('reports first-reply time, reply rate, demos, admissions, Meta categories and AI spend by source', async () => {
    const { agent, user } = await login('admin');
    await WhatsAppSettings.create({ key: 'default', enabled: true, aiEnabled: true, aiMonthlyCapInr: 500 });
    const t = new Date(Date.now() - 2 * 86400e3);
    const at = (s: number) => new Date(t.getTime() + s * 1000);

    const a = await enquiry(user._id, 'justdial', t, { stage: 'admitted', stageHistory: [{ toStage: 'demo_scheduled', changedBy: user._id }, { toStage: 'admitted', changedBy: user._id }] });
    const b = await enquiry(user._id, 'justdial', t, { stage: 'demo_scheduled' });
    await enquiry(user._id, 'justdial', t); // never got a reply
    const w = await enquiry(user._id, 'website', t);
    await enquiry(user._id, 'website', new Date(Date.now() - 60 * 86400e3)); // outside the window

    await log(a._id, 'outbound', at(30), { pricingCategory: 'utility' });
    await log(a._id, 'outbound', at(500), { pricingCategory: 'service' });
    await log(a._id, 'inbound', at(400));
    await log(b._id, 'outbound', at(90), { pricingCategory: 'utility' });
    await log(b._id, 'outbound', at(10), { status: 'failed' }); // refused: not a reply
    await log(w._id, 'outbound', at(20), { status: 'suppressed' }); // DND: not a reply
    await AiUsage.create({ modelName: 'claude-haiku-5-5', costInr: 42.5, month: monthKey() });

    const res = await agent.get('/api/analytics/response?days=30');
    expect(res.status).toBe(200);
    const { sources, metaMessages, ai } = res.body.data;
    expect(sources).toEqual([
      { source: 'justdial', enquiries: 3, gotReply: 2, medianFirstReplySeconds: 60, repliedBack: 1, demosBooked: 2, demosAttended: 1, admitted: 1 },
      { source: 'website', enquiries: 1, gotReply: 0, medianFirstReplySeconds: null, repliedBack: 0, demosBooked: 0, demosAttended: 0, admitted: 0 },
    ]);
    expect(metaMessages).toEqual([{ category: 'utility', count: 2 }, { category: 'service', count: 1 }]);
    expect(ai).toEqual({ spentThisMonthInr: 42.5, capInr: 500, enabled: true });
  });

  it('is admin only', async () => {
    const { agent } = await login('counsellor');
    expect((await agent.get('/api/analytics/response')).status).toBe(403);
  });
});
