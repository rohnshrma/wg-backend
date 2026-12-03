// No WhatsApp env vars in this file: proves the server still works and the
// feature degrades to 503 / "not_configured" instead of crashing.
import request from 'supertest';
import axios from 'axios';
import app from '../src/app';
import MessageLog from '../src/models/MessageLog';
import WhatsAppSettings from '../src/models/WhatsAppSettings';
import { sendWhatsAppText } from '../src/services/whatsappService';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

beforeAll(connectTestDB);
afterEach(async () => {
  jest.restoreAllMocks();
  await clearTestDB();
});
afterAll(disconnectTestDB);

describe('WhatsApp with no credentials set', () => {
  it('webhook verify and receive answer 503', async () => {
    expect((await request(app).get('/api/webhooks/whatsapp').query({ 'hub.mode': 'subscribe' })).status).toBe(503);
    expect((await request(app).post('/api/webhooks/whatsapp').send({})).status).toBe(503);
  });

  it('the rest of the API still answers', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
  });

  it('sends are logged as not configured, without any network call', async () => {
    const post = jest.spyOn(axios, 'post');
    await WhatsAppSettings.create({ key: 'default', enabled: true });
    expect(await sendWhatsAppText('9812345678', 'hi')).toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect((await MessageLog.findOne())!.error).toMatch(/not set/);
  });

  it('the master switch defaults to off', async () => {
    expect(await sendWhatsAppText('9812345678', 'hi')).toBe(false);
    expect((await MessageLog.findOne())!.error).toMatch(/switched off/);
  });
});
