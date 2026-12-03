import Student from '../models/Student';
import User from '../models/User';
import Enquiry from '../models/Enquiry';
import WhatsAppContact from '../models/WhatsAppContact';

/**
 * Regex matching any stored phone string whose last 10 digits are the same
 * as `phone`'s, ignoring spaces/dashes in between ("+91 98765 43210",
 * "919876543210" and "9876543210" all match). null if fewer than 10 digits.
 */
export const phoneSuffixPattern = (phone: string): string | null => {
  const last10 = (phone || '').replace(/[^0-9]/g, '').slice(-10);
  if (last10.length < 10) return null;
  return `${last10.split('').join('\\D*')}\\D*$`;
};

export const lastTenDigits = (phone: string): string | null => {
  const last10 = (phone || '').replace(/[^0-9]/g, '').slice(-10);
  return last10.length === 10 ? last10 : null;
};

/**
 * The 10-digit Indian mobile for a WhatsApp ID, or null for any other
 * country. WhatsApp IDs are full international numbers, so "last 10 digits"
 * is NOT safe here: UK 447700900123 ends in 7700900123, a valid-looking
 * Indian mobile that belongs to someone else.
 */
export const indianMobileFromWaId = (waId: string): string | null => {
  const digits = String(waId || '').replace(/\D/g, '');
  return /^91[6-9]\d{9}$/.test(digits) ? digits.slice(2) : null;
};

/**
 * Do Not Disturb is absolute: once someone is muted, nothing at all is
 * emailed or WhatsApped to them (reminders, receipts, notices, enquiry
 * follow-ups, anything) until an admin unmutes. It's enforced here, at the
 * lowest send layer, so no caller can forget to check it.
 *
 * Three sources of DND:
 *  - a Student muted by an admin (`notificationsMuted`)
 *  - an Enquiry marked DND (STOP / "Not interested" / admin)
 *  - a WhatsApp contact that opted out (WhatsApp channel only)
 *
 * Fails closed: if the lookup itself errors, the message is treated as
 * muted. A missed reminder is recoverable; messaging someone who said stop
 * is not.
 */
export const isRecipientMuted = async (
  channel: 'email' | 'whatsapp',
  to: string
): Promise<boolean> => {
  try {
    if (!to) return false;
    if (channel === 'email') {
      const email = to.trim().toLowerCase();
      // Match the profile contact email and the login email (password
      // reset etc. go to the latter), which can differ.
      const user = await User.findOne({ email }).select('_id');
      const studentMuted = await Student.exists({
        notificationsMuted: true,
        $or: [{ email }, ...(user ? [{ userId: user._id }] : [])],
      });
      if (studentMuted) return true;
      return !!(await Enquiry.exists({ email, doNotDisturb: true }));
    }
    // Phone numbers are stored in mixed formats (+91…, 91…, bare 10 digits),
    // so match on the last 10 digits.
    const pattern = phoneSuffixPattern(to);
    const last10 = lastTenDigits(to);
    if (!pattern || !last10) return false;
    const digits = to.replace(/\D/g, '');
    // Last-10-digit matching can over-match a foreign number onto an Indian
    // one. Here that only ever suppresses more, which is the safe direction.
    const [studentMuted, enquiryMuted, optedOut] = await Promise.all([
      Student.exists({ studentContactNumber: { $regex: pattern }, notificationsMuted: true }),
      Enquiry.exists({ mobile: last10, doNotDisturb: true }),
      WhatsAppContact.exists({ optedOut: true, $or: [{ mobile: last10 }, { waId: digits }] }),
    ]);
    return !!(studentMuted || enquiryMuted || optedOut);
  } catch (error) {
    console.error('Do Not Disturb lookup failed, suppressing the message to be safe:', error);
    return true;
  }
};
