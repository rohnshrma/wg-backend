// Imported FIRST by WhatsApp test files (before the app), so env.ts sees a
// fully configured WhatsApp setup. Jest gives each test file its own copy of
// process.env, so other suites keep running with WhatsApp unconfigured.
process.env.WHATSAPP_ACCESS_TOKEN = 'test-access-token';
process.env.WHATSAPP_PHONE_NUMBER_ID = '1000000000001';
process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = '2000000000002';
process.env.WHATSAPP_APP_SECRET = 'test-app-secret';
process.env.WHATSAPP_VERIFY_TOKEN = 'test-verify-token';

export const TEST_PHONE_NUMBER_ID = '1000000000001';
export const TEST_APP_SECRET = 'test-app-secret';
