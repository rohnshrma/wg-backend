import mongoose, { Document, Schema } from 'mongoose';

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * One row per WhatsApp user we've exchanged messages with. Tracks the two
 * things every outbound send depends on:
 *  - `lastInboundAt`: WhatsApp only allows free-form messages within 24h of
 *    the user's last message (the customer-service window). Outside it,
 *    only approved templates can be sent.
 *  - `optedOut`: the user said STOP / "Not interested" (or Meta reported
 *    they stopped our messages). Absolute: nothing is ever sent to them again.
 */
export interface IWhatsAppContact extends Document {
  waId: string; // digits with country code, as Meta sends it (e.g. 919876543210)
  mobile: string; // last 10 digits, for joining to Enquiry.mobile
  profileName?: string;
  lastInboundAt?: Date;
  optedOut: boolean;
  optedOutAt?: Date;
  optOutReason?: string;
  lastDeliveryError?: { code?: number; title?: string; at: Date };
  createdAt: Date;
  updatedAt: Date;
}

const whatsAppContactSchema = new Schema<IWhatsAppContact>(
  {
    waId: { type: String, required: true, unique: true, trim: true },
    mobile: { type: String, required: true, index: true },
    profileName: { type: String, trim: true, maxlength: 200 },
    lastInboundAt: Date,
    optedOut: { type: Boolean, default: false },
    optedOutAt: Date,
    optOutReason: { type: String, maxlength: 300 },
    lastDeliveryError: {
      code: Number,
      title: String,
      at: Date,
    },
  },
  { timestamps: true }
);

const WhatsAppContact = mongoose.model<IWhatsAppContact>('WhatsAppContact', whatsAppContactSchema);
export default WhatsAppContact;

export const isInServiceWindow = (contact: Pick<IWhatsAppContact, 'lastInboundAt'> | null | undefined, now = new Date()) =>
  !!contact?.lastInboundAt && now.getTime() - contact.lastInboundAt.getTime() < SERVICE_WINDOW_MS;
