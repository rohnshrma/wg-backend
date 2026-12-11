import { env } from "../config/env";
import transporter from "../config/email";
import { logMessage, htmlToPreview } from "../models/MessageLog";
import { isRecipientMuted } from "../utils/doNotDisturb";

interface EmailOptions {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
}

export const sendEmail = async (options: EmailOptions): Promise<boolean> => {
  const log = (status: "sent" | "failed" | "suppressed", error?: string) =>
    logMessage({
      channel: "email",
      to: options.to,
      subject: options.subject,
      preview: htmlToPreview(options.html),
      status,
      error,
    });
  if (await isRecipientMuted("email", options.to)) {
    console.log(`🔕 Email to ${options.to} suppressed (Do Not Disturb)`);
    await log("suppressed");
    return false;
  }
  try {
    await transporter.sendMail({
      from: `"${env.FROM_NAME || "WebiGeeks"}" <${env.FROM_EMAIL || env.SMTP_USER}>`,
      to: options.to,
      subject: options.subject,
      html: options.html,
      replyTo: options.replyTo,
    });
    console.log(`✉️  Email sent to ${options.to}`);
    await log("sent");
    return true;
  } catch (error: any) {
    console.error("Email send failed:", error);
    await log("failed", String(error?.message || error).slice(0, 500));
    await alertIfEmailLoginBroken(error);
    return false;
  }
};

/**
 * Gmail rejecting the SMTP login (535, e.g. the App Password was revoked)
 * stops every email silently. Tell the admins, at most once a day, in the
 * CRM and by phone notification. Never throws.
 */
export const alertIfEmailLoginBroken = async (error: any): Promise<void> => {
  const text = String(error?.response || error?.message || "");
  if (error?.responseCode !== 535 && !/\b535\b|Invalid login|BadCredentials/i.test(text)) return;
  try {
    const { default: IntegrationState } = await import("../models/IntegrationState");
    const state = await IntegrationState.read("email");
    const lastAlertAt = state.lastLoginAlertAt ? new Date(String(state.lastLoginAlertAt)).getTime() : 0;
    if (Date.now() - lastAlertAt < 24 * 60 * 60 * 1000) return;
    await IntegrationState.record("email", { lastLoginAlertAt: new Date(), lastLoginError: text.slice(0, 300) });

    const title = "Emails are not being sent ⚠️";
    const message =
      "Gmail rejected the website's email login, so receipts, payment confirmations and reminders are failing. " +
      "Create a new Gmail App Password and update SMTP_PASS in Render.";
    const { notifyAdmins } = await import("../utils/notifyAdmins");
    await notifyAdmins(title, message, "/admin/settings");
    const { default: User } = await import("../models/User");
    const { sendPushToUsers } = await import("./pushService");
    const admins = await User.find({ role: "admin", isActive: true }).select("_id").lean();
    await sendPushToUsers(admins.map((a) => a._id), { title, body: message, url: "/admin/settings", tag: "email-login" });
  } catch (alertError) {
    console.error("[email] could not alert admins about the login failure:", alertError);
  }
};

// ─── Email Templates ────────────────────────────────────────

// theme 'danger' swaps the header/button/info-box accent to red for
// sensitive notices (e.g. account paused) without duplicating the whole
// template shell for every color variant.
const baseTemplate = (content: string, title: string, theme: "brand" | "danger" = "brand") => {
  const headerGradient =
    theme === "danger"
      ? "linear-gradient(135deg, #DC2626 0%, #7C2D12 100%)"
      : "linear-gradient(135deg, #1672B8 0%, #606062 100%)";
  const btnGradient =
    theme === "danger"
      ? "linear-gradient(135deg, #DC2626 0%, #991B1B 100%)"
      : "linear-gradient(135deg, #1672B8 0%, #606062 100%)";
  const infoBoxBg = theme === "danger" ? "#FEF2F2" : "#E3EEF6";
  const infoBoxBorder = theme === "danger" ? "#DC2626" : "#1672B8";

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #f4f6fb; }
    .container { max-width: 600px; margin: 0 auto; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
    .header { background: ${headerGradient}; padding: 32px 24px; text-align: center; }
    .header h1 { margin: 0; color: #fff; font-size: 24px; font-weight: 800; }
    .header p { margin: 8px 0 0; color: rgba(255,255,255,0.7); font-size: 14px; }
    .body { padding: 32px 24px; }
    .body h2 { color: #0F172A; font-size: 20px; margin: 0 0 16px; }
    .body p { color: #475569; font-size: 15px; line-height: 1.7; margin: 0 0 16px; }
    .btn { display: inline-block; background: ${btnGradient}; color: #fff !important; text-decoration: none; padding: 14px 32px; border-radius: 10px; font-weight: 700; font-size: 15px; margin: 8px 0; }
    .btn-accent { background: linear-gradient(135deg, #F97316 0%, #EAB308 100%); }
    .info-box { background: ${infoBoxBg}; border-left: 4px solid ${infoBoxBorder}; padding: 16px; border-radius: 0 8px 8px 0; margin: 16px 0; }
    .info-box p { margin: 4px 0; color: #475569; font-size: 14px; }
    .info-box strong { color: #0F172A; }
    .footer { background: #0F172A; padding: 24px; text-align: center; }
    .footer p { color: rgba(255,255,255,0.4); font-size: 12px; margin: 4px 0; }
    .footer a { color: #1672B8; text-decoration: none; }
    .divider { border: none; border-top: 1px solid #E2E8F0; margin: 24px 0; }
  </style>
</head>
<body>
  <div style="padding: 20px;">
    <div class="container">
      <div class="header">
        <h1>🎓 WebiGeeks</h1>
        <p>Your AI Skill Partner</p>
      </div>
      <div class="body">
        ${content}
      </div>
      <div class="footer">
        <p>WebiGeeks — Your AI Skill Partner</p>
        <p>📞 ${env.CONTACT_PHONE || "+91 8766367815"} | ✉️ ${env.CONTACT_EMAIL || "webigeeksofficial@gmail.com"}</p>
        <p style="margin-top: 8px;"><a href="${env.SITE_URL || "https://webigeeks.com"}">Visit Website</a></p>
      </div>
    </div>
  </div>
</body>
</html>
`;
};

// 1. Welcome / Registration Email
export const sendWelcomeEmail = (to: string, name: string) =>
  sendEmail({
    to,
    subject: "Welcome to WebiGeeks! 🎉",
    html: baseTemplate(
      `
      <h2>Welcome, ${name}! 👋</h2>
      <p>Thank you for registering with <strong>WebiGeeks</strong>, your AI skill partner. We're excited to have you on board!</p>
      <p>Your account has been created successfully. Here's what you need to do next:</p>
      <div class="info-box">
        <p><strong>Step 1:</strong> Complete your profile with all required details</p>
        <p><strong>Step 2:</strong> Upload necessary documents</p>
        <p><strong>Step 3:</strong> Wait for admin approval</p>
      </div>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard/profile" class="btn">Complete Your Profile</a>
      </p>
      <p>If you have any questions, feel free to reach out to us.</p>
      `,
      "Welcome to WebiGeeks"
    ),
  });

// 2. Admission Approved Email
export const sendAdmissionApprovedEmail = (
  to: string,
  name: string,
  admissionId: string,
  courseName: string
) =>
  sendEmail({
    to,
    subject: `Admission Approved — ${admissionId} 🎓`,
    html: baseTemplate(
      `
      <h2>Congratulations, ${name}! 🎉</h2>
      <p>Your admission has been <strong style="color: #22C55E;">approved</strong>. Welcome to the WebiGeeks family!</p>
      <div class="info-box">
        <p><strong>Admission ID:</strong> ${admissionId}</p>
        <p><strong>Course:</strong> ${courseName}</p>
        <p><strong>Status:</strong> ✅ Approved</p>
      </div>
      <p>Please login to your dashboard to view your course details and make the fee payment.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard" class="btn">Go to Dashboard</a>
      </p>
      `,
      "Admission Approved"
    ),
  });

// 2b. Admission Rejected Email
export const sendAdmissionRejectedEmail = (
  to: string,
  name: string,
  reason: string
) =>
  sendEmail({
    to,
    subject: "Update on Your Admission — WebiGeeks",
    html: baseTemplate(
      `
      <h2>Hi ${name},</h2>
      <p>Thank you for your interest in WebiGeeks. After reviewing your registration, we're unable to approve it at this time.</p>
      <div class="info-box">
        <p><strong>Reason:</strong> ${reason}</p>
      </div>
      <p>If you believe this is a mistake or would like to discuss further, please contact our support team.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/contact" class="btn">Contact Support</a>
      </p>
      `,
      "Admission Update"
    ),
  });

// 3. Payment Confirmation Email
export const sendPaymentConfirmationEmail = (
  to: string,
  name: string,
  amount: number,
  receiptNumber: string,
  courseName: string,
  pendingAmount: number
) =>
  sendEmail({
    to,
    subject: `Payment Received — ₹${amount.toLocaleString("en-IN")} ✅`,
    html: baseTemplate(
      `
      <h2>Payment Received, ${name} ✅</h2>
      <p>We've received your payment. Here are the details:</p>
      <div class="info-box">
        <p><strong>Receipt #:</strong> ${receiptNumber}</p>
        <p><strong>Amount:</strong> ₹${amount.toLocaleString("en-IN")}</p>
        <p><strong>Course:</strong> ${courseName}</p>
        <p><strong>Remaining Balance:</strong> ₹${pendingAmount.toLocaleString("en-IN")}</p>
      </div>
      ${pendingAmount > 0 ? `<p>Your next installment will be due soon. Check your dashboard for details.</p>` : `<p style="color: #22C55E; font-weight: bold;">🎉 Your fees are fully paid!</p>`}
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard/payments" class="btn">View Payment History</a>
      </p>
      `,
      "Payment Confirmation"
    ),
  });

// 3b. Payment Receipt (explicit send/resend, includes the actual PDF link)
export const sendPaymentReceiptEmail = (
  to: string,
  name: string,
  receiptNumber: string,
  receiptUrl: string,
  courseName: string,
  amount: number
) =>
  sendEmail({
    to,
    subject: `Your Payment Receipt — ${receiptNumber} 🧾`,
    html: baseTemplate(
      `
      <h2>Hi ${name},</h2>
      <p>Here's your payment receipt, as requested.</p>
      <div class="info-box">
        <p><strong>Receipt #:</strong> ${receiptNumber}</p>
        <p><strong>Amount:</strong> ₹${amount.toLocaleString("en-IN")}</p>
        <p><strong>Course:</strong> ${courseName}</p>
      </div>
      <p style="text-align: center;">
        <a href="${receiptUrl}" class="btn">Download Receipt PDF</a>
      </p>
      `,
      "Payment Receipt"
    ),
  });

// 4. Password Reset Email
export const sendPasswordResetEmail = (to: string, resetUrl: string) =>
  sendEmail({
    to,
    subject: "Reset Your Password — WebiGeeks",
    html: baseTemplate(
      `
      <h2>Password Reset Request</h2>
      <p>We received a request to reset your password. Click the button below to create a new password:</p>
      <p style="text-align: center;">
        <a href="${resetUrl}" class="btn btn-accent">Reset Password</a>
      </p>
      <p>This link will expire in <strong>30 minutes</strong>.</p>
      <hr class="divider">
      <p style="font-size: 13px; color: #94A3B8;">If you didn't request this, you can safely ignore this email. Your password won't be changed.</p>
      `,
      "Reset Password"
    ),
  });

// 5. New Lead Notification (to Admin)
export const sendNewLeadNotification = (
  name: string,
  phone: string,
  email: string,
  course: string,
  source: string
) =>
  sendEmail({
    to: env.ADMIN_EMAIL || env.CONTACT_EMAIL || "webigeeksofficial@gmail.com",
    subject: `🔔 New Lead: ${name} — ${course}`,
    html: baseTemplate(
      `
      <h2>New Inquiry Received 🔔</h2>
      <p>A new lead has been captured from the website.</p>
      <div class="info-box">
        <p><strong>Name:</strong> ${name}</p>
        <p><strong>Phone:</strong> ${phone}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Course Interested:</strong> ${course}</p>
        <p><strong>Source:</strong> ${source}</p>
      </div>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/admin/leads" class="btn btn-accent">View in Dashboard</a>
      </p>
      `,
      "New Lead"
    ),
  });

// 6. Installment Due Reminder
export const sendInstallmentReminderEmail = (
  to: string,
  name: string,
  amount: number,
  dueDate: string,
  installmentNumber: number
) =>
  sendEmail({
    to,
    subject: `⏰ Installment #${installmentNumber} Due — ₹${amount.toLocaleString("en-IN")}`,
    html: baseTemplate(
      `
      <h2>Payment Reminder, ${name} ⏰</h2>
      <p>This is a friendly reminder that your installment payment is due.</p>
      <div class="info-box">
        <p><strong>Installment #:</strong> ${installmentNumber}</p>
        <p><strong>Amount:</strong> ₹${amount.toLocaleString("en-IN")}</p>
        <p><strong>Due Date:</strong> ${dueDate}</p>
      </div>
      <p>Please make the payment at the earliest to avoid any issues.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard/payments" class="btn">Make Payment</a>
      </p>
      `,
      "Payment Reminder"
    ),
  });

// 7. Course Completion Certificate Email
export const sendCourseCompletionEmail = (
  to: string,
  name: string,
  courseName: string
) =>
  sendEmail({
    to,
    subject: `🎓 Congratulations! You've Completed ${courseName}`,
    html: baseTemplate(
      `
      <h2>Congratulations, ${name}! 🎓🎉</h2>
      <p>You have successfully completed the <strong>${courseName}</strong> course at WebiGeeks!</p>
      <p>We're incredibly proud of your dedication and hard work. You're now equipped with industry-ready skills.</p>
      <div class="info-box">
        <p><strong>Course:</strong> ${courseName}</p>
        <p><strong>Status:</strong> ✅ Completed</p>
      </div>
      <p>Your certificate will be available for download in your dashboard soon.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard/documents" class="btn">View Certificate</a>
      </p>
      <p>Keep learning, keep growing! 🚀</p>
      `,
      "Course Completed"
    ),
  });

// 9. AutoPay — pre-debit reminder (informational, not a payment request —
// the student already authorized recurring auto-debit at mandate setup)
export const sendAutoDebitReminderEmail = (
  to: string,
  name: string,
  amount: number,
  dueDate: string,
  installmentNumber: number
) =>
  sendEmail({
    to,
    subject: `🔔 Upcoming AutoPay debit — Installment #${installmentNumber} on ${dueDate}`,
    html: baseTemplate(
      `
      <h2>Upcoming AutoPay Debit, ${name} 🔔</h2>
      <p>As part of your UPI AutoPay mandate, the next installment will be automatically debited from your linked account.</p>
      <div class="info-box">
        <p><strong>Installment #:</strong> ${installmentNumber}</p>
        <p><strong>Amount:</strong> ₹${amount.toLocaleString("en-IN")}</p>
        <p><strong>Debit Date:</strong> ${dueDate}</p>
      </div>
      <p>No action is needed from you — please ensure sufficient balance is available in your linked account on the debit date.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard/payments" class="btn">View Payment Schedule</a>
      </p>
      `,
      "Upcoming AutoPay Debit"
    ),
  });

// 10. AutoPay — debit succeeded
export const sendAutoDebitSuccessEmail = (
  to: string,
  name: string,
  amount: number,
  installmentNumber: number,
  receiptUrl?: string
) =>
  sendEmail({
    to,
    subject: `✅ AutoPay debit successful — Installment #${installmentNumber}`,
    html: baseTemplate(
      `
      <h2>Payment Successful, ${name} ✅</h2>
      <p>Your AutoPay installment was debited successfully.</p>
      <div class="info-box">
        <p><strong>Installment #:</strong> ${installmentNumber}</p>
        <p><strong>Amount:</strong> ₹${amount.toLocaleString("en-IN")}</p>
      </div>
      ${
        receiptUrl
          ? `<p style="text-align: center;"><a href="${receiptUrl}" class="btn">Download Receipt</a></p>`
          : ""
      }
      `,
      "AutoPay Debit Successful"
    ),
  });

// 11. AutoPay — debit failed (to student)
export const sendAutoDebitFailedEmail = (
  to: string,
  name: string,
  amount: number,
  installmentNumber: number
) =>
  sendEmail({
    to,
    subject: `⚠️ AutoPay debit failed — Installment #${installmentNumber}`,
    html: baseTemplate(
      `
      <h2>Payment Attempt Failed, ${name} ⚠️</h2>
      <p>We were unable to auto-debit your installment. This can happen if there's insufficient balance or the mandate needs re-authentication.</p>
      <div class="info-box">
        <p><strong>Installment #:</strong> ${installmentNumber}</p>
        <p><strong>Amount:</strong> ₹${amount.toLocaleString("en-IN")}</p>
      </div>
      <p>Our team will reach out to help resolve this — you can also contact us directly or make a manual payment from your dashboard.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/dashboard/payments" class="btn btn-accent">View Payments</a>
      </p>
      `,
      "AutoPay Debit Failed"
    ),
  });

// 12. AutoPay — debit failed / mandate needs attention (to Admin)
export const sendMandateAlertEmail = (
  studentName: string,
  admissionId: string | undefined,
  reason: string
) =>
  sendEmail({
    to: env.ADMIN_EMAIL || env.CONTACT_EMAIL || "webigeeksofficial@gmail.com",
    subject: `⚠️ AutoPay mandate needs attention — ${studentName}`,
    html: baseTemplate(
      `
      <h2>AutoPay Mandate Needs Follow-up ⚠️</h2>
      <div class="info-box">
        <p><strong>Student:</strong> ${studentName}</p>
        ${admissionId ? `<p><strong>Admission ID:</strong> ${admissionId}</p>` : ""}
        <p><strong>Reason:</strong> ${reason}</p>
      </div>
      <p>A counsellor should follow up manually to resolve this.</p>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/admin/payments" class="btn btn-accent">View in Dashboard</a>
      </p>
      `,
      "AutoPay Mandate Alert"
    ),
  });

// 13. Account Paused (admin-initiated, subject/message fully editable by
// the admin before sending — see student.controller.ts#pauseStudent).
export const sendAccountPausedEmail = (to: string, subject: string, message: string) =>
  sendEmail({
    to,
    subject,
    html: baseTemplate(
      `
      <h2 style="color: #DC2626;">⚠️ Account Access Paused</h2>
      <div class="info-box">
        <p style="white-space: pre-wrap; margin: 0;">${message}</p>
      </div>
      <p style="text-align: center;">
        <a href="${env.SITE_URL || "https://webigeeks.com"}/contact" class="btn">Contact Support</a>
      </p>
      `,
      subject,
      "danger"
    ),
  });

// Admission cancellation notice — like the pause notice, the admin authors
// the full subject/body, so it's rendered as-is (escaped) in the red theme.
export const sendAdmissionCancelledEmail = (to: string, subject: string, message: string) =>
  sendEmail({
    to,
    subject,
    html: baseTemplate(
      `
      <h2 style="color: #DC2626;">Admission Cancelled</h2>
      <div class="info-box">
        <p style="white-space: pre-wrap; margin: 0;">${message
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>
      </div>
      `,
      subject,
      "danger"
    ),
  });

// 8. General Broadcast / Announcement Email
export const sendBroadcastEmail = (
  to: string,
  subject: string,
  message: string
) =>
  sendEmail({
    to,
    subject: `📢 ${subject}`,
    html: baseTemplate(
      `
      <h2>${subject}</h2>
      <p>${message}</p>
      <hr class="divider">
      <p style="font-size: 13px; color: #94A3B8;">This is a broadcast message from WebiGeeks. If you have questions, reply to this email.</p>
      `,
      subject
    ),
  });
