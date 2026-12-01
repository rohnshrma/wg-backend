import axios from 'axios';
import { describeWhatsAppEnv, getWhatsAppRuntime } from '../config/whatsapp';
import MessageLog from '../models/MessageLog';
import WhatsAppTemplate from '../models/WhatsAppTemplate';
import { BadGatewayError, BadRequestError, ServiceUnavailableError } from '../utils/apiError';

/**
 * Thin wrappers over the WhatsApp Cloud API's number-management calls.
 * Used by the admin status endpoint and by scripts/whatsappSetup.ts, which
 * is how the number gets verified and registered (run it in the Render
 * shell so the token never leaves Render).
 */

const authed = async (needs: 'phone' | 'waba') => {
  const runtime = await getWhatsAppRuntime();
  if (!runtime.accessToken) throw new ServiceUnavailableError('WHATSAPP_ACCESS_TOKEN is not set');
  if (needs === 'phone' && !runtime.phoneNumberId) throw new ServiceUnavailableError('WhatsApp phone number ID is not set');
  if (needs === 'waba' && !runtime.businessAccountId) throw new ServiceUnavailableError('WhatsApp Business Account ID is not set');
  return { runtime, headers: { Authorization: `Bearer ${runtime.accessToken}` } };
};

const describeError = (error: any) =>
  JSON.stringify(error?.response?.data?.error || error?.response?.data || error?.message).slice(0, 500);

const call = async <T = any>(fn: () => Promise<{ data: T }>, what: string): Promise<T> => {
  try {
    return (await fn()).data;
  } catch (error) {
    throw new BadGatewayError(`${what} failed: ${describeError(error)}`);
  }
};

export const getPhoneNumberInfo = async () => {
  const { runtime, headers } = await authed('phone');
  const fields = 'display_phone_number,verified_name,code_verification_status,quality_rating,platform_type,name_status';
  return call(() => axios.get(`${runtime.graphBase}/${runtime.phoneNumberId}?fields=${fields}`, { headers, timeout: 10000 }), 'Phone number lookup');
};

export const requestVerificationCode = async (method: 'SMS' | 'VOICE' = 'SMS') => {
  const { runtime, headers } = await authed('phone');
  return call(
    () => axios.post(`${runtime.graphBase}/${runtime.phoneNumberId}/request_code`, { code_method: method, language: 'en_US' }, { headers, timeout: 15000 }),
    'request_code'
  );
};

export const verifyCode = async (code: string) => {
  if (!/^\d{6}$/.test(String(code || '').replace(/\D/g, ''))) throw new BadRequestError('The verification code is 6 digits');
  const { runtime, headers } = await authed('phone');
  return call(
    () => axios.post(`${runtime.graphBase}/${runtime.phoneNumberId}/verify_code`, { code: String(code).replace(/\D/g, '') }, { headers, timeout: 15000 }),
    'verify_code'
  );
};

/** `pin` is the 6-digit two-step verification PIN you choose for this number. */
export const registerNumber = async (pin: string) => {
  if (!/^\d{6}$/.test(String(pin || ''))) throw new BadRequestError('The two-step verification PIN must be 6 digits');
  const { runtime, headers } = await authed('phone');
  return call(
    () => axios.post(`${runtime.graphBase}/${runtime.phoneNumberId}/register`, { messaging_product: 'whatsapp', pin }, { headers, timeout: 15000 }),
    'register'
  );
};

/** Subscribes our Meta app to this WABA so its webhooks reach us. */
export const subscribeAppToWaba = async () => {
  const { runtime, headers } = await authed('waba');
  return call(() => axios.post(`${runtime.graphBase}/${runtime.businessAccountId}/subscribed_apps`, {}, { headers, timeout: 15000 }), 'subscribed_apps');
};

export const getWabaSubscriptions = async () => {
  const { runtime, headers } = await authed('waba');
  return call(() => axios.get(`${runtime.graphBase}/${runtime.businessAccountId}/subscribed_apps`, { headers, timeout: 10000 }), 'subscribed_apps lookup');
};

/**
 * Health/status for the admin panel and setup checks. Never includes
 * secrets, only whether each one is present. Live Meta lookups are
 * best-effort: a failure is reported in the result, not thrown.
 */
export const getWhatsAppHealth = async () => {
  const runtime = await getWhatsAppRuntime();
  const env = describeWhatsAppEnv();

  const live = async <T>(fn: () => Promise<T>) => {
    try {
      return { ok: true as const, data: await fn() };
    } catch (error: any) {
      return { ok: false as const, error: error.message as string };
    }
  };

  const [phone, subscriptions, templateCounts, lastInbound, lastOutbound] = await Promise.all([
    runtime.configured ? live(getPhoneNumberInfo) : Promise.resolve(null),
    runtime.accessToken && runtime.businessAccountId ? live(getWabaSubscriptions) : Promise.resolve(null),
    WhatsAppTemplate.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    MessageLog.findOne({ channel: 'whatsapp', direction: 'inbound' }).sort({ createdAt: -1 }).select('createdAt'),
    MessageLog.findOne({ channel: 'whatsapp', direction: 'outbound' }).sort({ createdAt: -1 }).select('createdAt status error'),
  ]);

  const problems: string[] = [];
  if (!env.accessToken) problems.push('WHATSAPP_ACCESS_TOKEN is not set in Render');
  if (!runtime.phoneNumberId) problems.push('Phone number ID is not set');
  if (!runtime.businessAccountId) problems.push('WhatsApp Business Account ID is not set');
  if (!env.appSecret) problems.push('WHATSAPP_APP_SECRET is not set, so incoming webhooks are refused');
  if (!env.verifyToken) problems.push('WHATSAPP_VERIFY_TOKEN is not set, so Meta cannot verify the webhook URL');
  if (!runtime.enabled) problems.push('WhatsApp is switched off in admin settings (nothing will be sent)');
  if (phone && !phone.ok) problems.push(`Meta phone lookup failed: ${phone.error}`);
  if (phone?.ok && phone.data?.code_verification_status && phone.data.code_verification_status !== 'VERIFIED') {
    problems.push(`Phone number not verified yet (${phone.data.code_verification_status})`);
  }

  return {
    ready: problems.length === 0,
    problems,
    enabled: runtime.enabled,
    env,
    phoneNumberId: runtime.phoneNumberId || null,
    businessAccountId: runtime.businessAccountId || null,
    phone,
    subscriptions,
    templates: Object.fromEntries(templateCounts.map((t: any) => [t._id, t.count])),
    lastInboundAt: lastInbound?.createdAt || null,
    lastOutbound: lastOutbound
      ? { at: lastOutbound.createdAt, status: lastOutbound.status, error: lastOutbound.error }
      : null,
  };
};
