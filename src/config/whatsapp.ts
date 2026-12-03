import env from './env';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';

/**
 * Everything a WhatsApp call needs, resolved per call: secrets from env,
 * IDs from the settings document (falling back to env). Resolved at call
 * time rather than module load so an admin's settings change applies
 * immediately and tests can vary it.
 */
export interface WhatsAppRuntime {
  enabled: boolean; // admin master switch
  configured: boolean; // token + phone number ID present
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  graphBase: string; // https://graph.facebook.com/vXX.X
  messagesUrl: string;
  templateLanguage: string;
  adminAlertNumbers: string[];
}

export const graphBase = (): string => `https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}`;

export const getWhatsAppRuntime = async (): Promise<WhatsAppRuntime> => {
  const settings = await getWhatsAppSettings();
  const phoneNumberId = settings.phoneNumberId || env.WHATSAPP_PHONE_NUMBER_ID;
  const businessAccountId = settings.businessAccountId || env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const accessToken = env.WHATSAPP_ACCESS_TOKEN;
  const adminFallback = (env.ADMIN_WHATSAPP || env.WHATSAPP_ADMIN_PHONE).replace(/\D/g, '');
  return {
    enabled: settings.enabled,
    configured: !!(accessToken && phoneNumberId),
    accessToken,
    phoneNumberId,
    businessAccountId,
    graphBase: graphBase(),
    messagesUrl: `${graphBase()}/${phoneNumberId}/messages`,
    templateLanguage: settings.templateLanguage || 'en',
    adminAlertNumbers: settings.adminAlertNumbers?.length
      ? settings.adminAlertNumbers
      : adminFallback
        ? [adminFallback]
        : [],
  };
};

/** Which secrets/IDs are present, never their values. Safe to return to admins. */
export const describeWhatsAppEnv = () => ({
  accessToken: !!env.WHATSAPP_ACCESS_TOKEN,
  appSecret: !!env.WHATSAPP_APP_SECRET,
  verifyToken: !!env.WHATSAPP_VERIFY_TOKEN,
  phoneNumberIdFromEnv: env.WHATSAPP_PHONE_NUMBER_ID || null,
  businessAccountIdFromEnv: env.WHATSAPP_BUSINESS_ACCOUNT_ID || null,
  graphVersion: env.WHATSAPP_GRAPH_VERSION,
});
