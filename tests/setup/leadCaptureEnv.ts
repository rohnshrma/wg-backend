// Import FIRST in lead-capture tests: WhatsApp + SMS forwarder + Gmail all configured.
import './whatsappEnv';

process.env.SMS_FORWARDER_TOKEN = 'test-forwarder-token';
process.env.GMAIL_CLIENT_ID = 'test-gmail-client';
process.env.GMAIL_CLIENT_SECRET = 'test-gmail-secret';
process.env.GMAIL_REFRESH_TOKEN = 'test-gmail-refresh';

export const FORWARDER_TOKEN = 'test-forwarder-token';
