import axios from "axios";
import mongoose from "mongoose";
import { env } from "../config/env";
import { getWhatsAppRuntime } from "../config/whatsapp";
import { logMessage, MessageMedia } from "../models/MessageLog";
import WhatsAppContact, { isInServiceWindow } from "../models/WhatsAppContact";
import WhatsAppTemplate from "../models/WhatsAppTemplate";
import { isRecipientMuted } from "../utils/doNotDisturb";
import { recordChatActivity } from "./whatsappChatState";

export type WhatsAppSendFailure =
  | "dnd"
  | "disabled"
  | "not_configured"
  | "outside_window"
  | "template_not_approved"
  | "invalid_number"
  | "api_error";

export interface WhatsAppSendResult {
  ok: boolean;
  messageId?: string;
  reason?: WhatsAppSendFailure;
  error?: string;
}

export interface WhatsAppSendMeta {
  enquiryId?: mongoose.Types.ObjectId | string;
  templateName?: string;
  sentBy?: mongoose.Types.ObjectId | string; // staff user who typed it in the chat view
  media?: MessageMedia;
}

// Format phone number to WhatsApp format (91XXXXXXXXXX)
export const formatPhone = (phone: string): string => {
  const cleaned = (phone || "").replace(/[^0-9]/g, "");
  if (cleaned.startsWith("91") && cleaned.length === 12) return cleaned;
  if (cleaned.length === 10) return `91${cleaned}`;
  return cleaned;
};

const previewOf = (data: any): string => {
  if (data.type === "text") return data.text?.body || "";
  if (data.type === "template") {
    const params: string[] =
      data.template?.components
        ?.find((c: any) => c.type === "body")
        ?.parameters?.map((p: any) => p.text) || [];
    return `[template ${data.template?.name}] ${params.join(" | ")}`.trim();
  }
  if (data.type === "interactive") return data.interactive?.body?.text || "[interactive]";
  if (data.type === "document") return `[document] ${data.document?.filename || data.document?.link || ""}`;
  if (data.type === "image" || data.type === "video") return `[${data.type}] ${data[data.type]?.caption || ""}`.trim();
  return `[${data.type || "message"}]`;
};

/**
 * The single exit point for every WhatsApp message. In order:
 *  1. Do Not Disturb (student mute, enquiry DND, WhatsApp opt-out): absolute.
 *  2. Admin master switch (WhatsAppSettings.enabled).
 *  3. Credentials present.
 *  4. POST to Meta; every outcome is written to MessageLog.
 */
export const postWhatsAppMessage = async (
  data: any,
  meta: WhatsAppSendMeta = {}
): Promise<WhatsAppSendResult> => {
  const to = String(data.to || "");
  const base = {
    channel: "whatsapp" as const,
    direction: "outbound" as const,
    to,
    preview: previewOf(data),
    messageType: data.type,
    templateName: meta.templateName,
    enquiryId: meta.enquiryId,
    sentBy: meta.sentBy,
    media: meta.media,
  };
  const fail = async (reason: WhatsAppSendFailure, error?: string): Promise<WhatsAppSendResult> => {
    await logMessage({ ...base, status: reason === "dnd" ? "suppressed" : "failed", error: error || reason });
    return { ok: false, reason, error };
  };

  if (!/^\d{11,15}$/.test(to)) return fail("invalid_number", `Not a valid WhatsApp number: "${to}"`);

  if (await isRecipientMuted("whatsapp", to)) {
    console.log("🔕 WhatsApp message suppressed (Do Not Disturb)");
    return fail("dnd");
  }

  let runtime;
  try {
    runtime = await getWhatsAppRuntime();
  } catch (error: any) {
    return fail("not_configured", `Could not load WhatsApp settings: ${error.message}`);
  }
  if (!runtime.enabled) return fail("disabled", "WhatsApp is switched off in admin settings");
  if (!runtime.configured) return fail("not_configured", "WhatsApp access token or phone number ID is not set");

  try {
    const response = await axios.post(runtime.messagesUrl, data, {
      headers: {
        Authorization: `Bearer ${runtime.accessToken}`,
        "Content-Type": "application/json",
      },
      timeout: 10000,
    });
    const messageId: string | undefined = response?.data?.messages?.[0]?.id;
    await logMessage({ ...base, status: "sent", providerMessageId: messageId, deliveryStatus: "sent" });
    if (meta.enquiryId) await recordChatActivity(meta.enquiryId, "outbound", base.preview);
    console.log("📱 WhatsApp message sent");
    return { ok: true, messageId };
  } catch (error: any) {
    const detail = JSON.stringify(error.response?.data || error.message).slice(0, 500);
    console.error("WhatsApp send failed:", detail);
    return fail("api_error", detail);
  }
};

// Existing callers only care whether it went out.
const sendWhatsAppRequest = async (data: any): Promise<boolean> => (await postWhatsAppMessage(data)).ok;

// Meta rejects template parameters containing newlines/tabs or 4+ spaces in
// a row. These values come from enquirers (names) and Justdial (categories).
export const sanitizeTemplateParam = (value: string): string =>
  String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 200) || "-";

/**
 * Send an approved template. Templates are the only thing WhatsApp allows
 * outside the 24-hour customer-service window, so this is how every first
 * message and every follow-up goes out. Refuses (and logs) any template
 * that isn't APPROVED in our DB.
 */
export const sendTemplateMessage = async (opts: {
  to: string;
  templateName: string;
  bodyParams?: string[];
  enquiryId?: mongoose.Types.ObjectId | string;
  sentBy?: mongoose.Types.ObjectId | string;
}): Promise<WhatsAppSendResult> => {
  const to = formatPhone(opts.to);
  const template = await WhatsAppTemplate.findOne({ name: opts.templateName }).sort({ updatedAt: -1 });
  const data = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: opts.templateName,
      language: { code: template?.language || "en" },
      components: opts.bodyParams?.length
        ? [
            {
              type: "body",
              parameters: opts.bodyParams.map((text) => ({ type: "text", text: sanitizeTemplateParam(text) })),
            },
          ]
        : [],
    },
  };
  if (!template || template.status !== "APPROVED") {
    await logMessage({
      channel: "whatsapp",
      direction: "outbound",
      to,
      preview: previewOf(data),
      messageType: "template",
      templateName: opts.templateName,
      enquiryId: opts.enquiryId,
      status: "failed",
      error: `template_not_approved (status: ${template?.status || "missing"})`,
    });
    return { ok: false, reason: "template_not_approved" };
  }
  return postWhatsAppMessage(data, { enquiryId: opts.enquiryId, templateName: opts.templateName, sentBy: opts.sentBy });
};

/** True if this number messaged us in the last 24 hours. */
export const canSendFreeform = async (phone: string): Promise<boolean> => {
  const contact = await WhatsAppContact.findOne({ waId: formatPhone(phone) }).select("lastInboundAt");
  return isInServiceWindow(contact);
};

/**
 * Send any non-template message (text, interactive buttons, document),
 * only inside the 24-hour customer-service window. Outside it, Meta would
 * reject it anyway; refusing here keeps the reason readable in MessageLog.
 */
export const sendFreeformMessage = async (
  to: string,
  payload: Record<string, any>,
  meta: WhatsAppSendMeta = {}
): Promise<WhatsAppSendResult> => {
  const waTo = formatPhone(to);
  const data = { messaging_product: "whatsapp", recipient_type: "individual", to: waTo, ...payload };
  if (!(await canSendFreeform(waTo))) {
    await logMessage({
      channel: "whatsapp",
      direction: "outbound",
      to: waTo,
      preview: previewOf(data),
      messageType: payload.type,
      enquiryId: meta.enquiryId,
      status: "failed",
      error: "outside_window: no message from this number in the last 24 hours, send a template instead",
    });
    return { ok: false, reason: "outside_window" };
  }
  return postWhatsAppMessage(data, meta);
};

export const sendFreeformText = (to: string, body: string, meta: WhatsAppSendMeta = {}) =>
  // preview_url shows WhatsApp's link preview card when the text has a link.
  sendFreeformMessage(to, { type: "text", text: { preview_url: /https?:\/\//i.test(body), body } }, meta);

// 1. Send text message
export const sendWhatsAppText = (to: string, body: string) =>
  sendWhatsAppRequest({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: formatPhone(to),
    type: "text",
    text: { preview_url: false, body },
  });

// 2. Welcome message
export const sendWelcomeWhatsApp = (to: string, name: string) =>
  sendWhatsAppText(
    to,
    `🎓 *Welcome to WebiGeeks, ${name}!*\n\nThank you for registering. Your account has been created.\n\n📋 Next steps:\n1. Complete your profile\n2. Upload documents\n3. Wait for approval\n\nLogin: ${env.SITE_URL || "https://webigeeks.com"}/login\n\nNeed help? Reply to this message or call us. 📞`
  );

// 3. Admission approved message
export const sendAdmissionApprovedWhatsApp = (
  to: string,
  name: string,
  admissionId: string,
  courseName: string
) =>
  sendWhatsAppText(
    to,
    `🎉 *Congratulations, ${name}!*\n\nYour admission has been *APPROVED*.\n\n📋 Details:\n• Admission ID: ${admissionId}\n• Course: ${courseName}\n• Status: ✅ Approved\n\nLogin to your dashboard to view course details and make payment.\n🔗 ${env.SITE_URL || "https://webigeeks.com"}/dashboard`
  );

// 3b. Admission rejected message
export const sendAdmissionRejectedWhatsApp = (
  to: string,
  name: string,
  reason: string
) =>
  sendWhatsAppText(
    to,
    `Hi ${name},\n\nThank you for your interest in WebiGeeks. After reviewing your registration, we're unable to approve it at this time.\n\n📋 Reason: ${reason}\n\nContact us if you'd like to discuss further.`
  );

// 4. Payment received message
export const sendPaymentWhatsApp = (
  to: string,
  name: string,
  amount: number,
  receiptNumber: string
) =>
  sendWhatsAppText(
    to,
    `✅ *Payment Received, ${name}!*\n\n💰 Amount: ₹${amount.toLocaleString("en-IN")}\n🧾 Receipt: ${receiptNumber}\n\nView history: ${env.SITE_URL || "https://webigeeks.com"}/dashboard/payments\n\nThank you! 🙏`
  );

// 4b. Payment receipt (explicit send/resend, includes the actual PDF link)
export const sendPaymentReceiptWhatsApp = (
  to: string,
  name: string,
  receiptNumber: string,
  receiptUrl: string,
  amount: number
) =>
  sendWhatsAppText(
    to,
    `🧾 *Your Payment Receipt, ${name}*\n\n💰 Amount: ₹${amount.toLocaleString("en-IN")}\n🧾 Receipt: ${receiptNumber}\n\n📄 Download: ${receiptUrl}\n\nThank you! 🙏`
  );

// 5. Installment reminder
export const sendInstallmentReminderWhatsApp = (
  to: string,
  name: string,
  amount: number,
  dueDate: string
) =>
  sendWhatsAppText(
    to,
    `⏰ *Payment Reminder, ${name}*\n\nYour installment of ₹${amount.toLocaleString("en-IN")} is due on ${dueDate}.\n\nPlease make the payment at the earliest.\n🔗 ${env.SITE_URL || "https://webigeeks.com"}/dashboard/payments`
  );

// 6. Lead follow-up (admin-triggered)
export const sendLeadFollowUpWhatsApp = (
  to: string,
  name: string,
  courseName: string
) =>
  sendWhatsAppText(
    to,
    `Hi ${name}! 👋\n\nThank you for your interest in *${courseName}* at WebiGeeks.\n\nWe'd love to help you get started! Here's what we offer:\n✅ 100% Practical Training\n✅ AI-Integrated Curriculum\n✅ Placement Assistance\n✅ Flexible Timings\n\n📞 Call us or reply to this message to book a FREE demo class!\n\n🔗 ${env.SITE_URL || "https://webigeeks.com"}/courses`
  );
