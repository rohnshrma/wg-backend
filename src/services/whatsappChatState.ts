import mongoose from 'mongoose';
import Enquiry from '../models/Enquiry';

/**
 * Keeps the per-enquiry WhatsApp chat summary (`Enquiry.whatsapp`) that the
 * staff chat view lists and badges. Best-effort: a failure here must never
 * fail a send or the webhook, so errors are logged and swallowed.
 */
export const recordChatActivity = async (
  enquiryId: mongoose.Types.ObjectId | string,
  direction: 'inbound' | 'outbound',
  preview: string,
  at: Date = new Date()
): Promise<void> => {
  try {
    await Enquiry.updateOne(
      { _id: enquiryId },
      {
        $set: {
          'whatsapp.lastMessageAt': at,
          'whatsapp.lastMessagePreview': String(preview || '').slice(0, 200),
          'whatsapp.lastMessageDirection': direction,
        },
        ...(direction === 'inbound' ? { $inc: { 'whatsapp.unread': 1 } } : {}),
      }
    );
  } catch (error) {
    console.error('[whatsapp] could not update chat state:', error);
  }
};

export const isHumanTakeover = (enquiry: { whatsapp?: { humanTakeover?: { active?: boolean } } } | null | undefined) =>
  !!enquiry?.whatsapp?.humanTakeover?.active;
