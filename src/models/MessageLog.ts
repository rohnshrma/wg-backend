import mongoose, { Document, Schema } from 'mongoose';

// One row per email / WhatsApp message, in either direction. Outbound rows are
// written by the low-level senders in emailService/whatsappService, so every
// message, automated or admin-triggered, leaves a record of what went to whom
// and whether the provider accepted it. Inbound WhatsApp messages are written
// by the WhatsApp webhook, and Meta's delivery/read receipts update the
// matching outbound row. Lets an admin show exactly what a student or
// enquirer was sent and said, which in-app Notifications can't do.
export type MessageDirection = 'outbound' | 'inbound';
export type DeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface MessageMedia {
  id: string; // Meta media ID
  mimeType: string;
  filename?: string;
  caption?: string;
}

export interface IMessageLog extends Document {
  channel: 'email' | 'whatsapp';
  direction: MessageDirection;
  to: string;
  from?: string;
  subject?: string;
  preview: string;
  // Our own outcome: sent = provider accepted it, failed = provider refused or
  // a precondition failed (see error), suppressed = Do Not Disturb blocked it,
  // received = inbound message.
  status: 'sent' | 'failed' | 'suppressed' | 'received';
  error?: string;
  // WhatsApp only
  providerMessageId?: string; // Meta's wamid
  messageType?: string; // text, template, button, interactive, image…
  templateName?: string;
  deliveryStatus?: DeliveryStatus; // from Meta's status webhooks
  deliveredAt?: Date;
  readAt?: Date;
  failedAt?: Date;
  pricingCategory?: string; // utility / marketing / service / authentication
  enquiryId?: mongoose.Types.ObjectId;
  sentBy?: mongoose.Types.ObjectId; // staff user, for messages typed in the chat view
  media?: MessageMedia; // photo/file, held by Meta (see services/whatsappMedia)
  createdAt: Date;
}

const messageLogSchema = new Schema<IMessageLog>(
  {
    channel: { type: String, enum: ['email', 'whatsapp'], required: true },
    direction: { type: String, enum: ['outbound', 'inbound'], default: 'outbound' },
    to: { type: String, required: true, lowercase: true, trim: true },
    from: { type: String, trim: true },
    subject: String,
    preview: { type: String, default: '' },
    status: { type: String, enum: ['sent', 'failed', 'suppressed', 'received'], required: true },
    error: String,
    providerMessageId: String,
    messageType: String,
    templateName: String,
    deliveryStatus: { type: String, enum: ['sent', 'delivered', 'read', 'failed'] },
    deliveredAt: Date,
    readAt: Date,
    failedAt: Date,
    pricingCategory: String,
    enquiryId: { type: Schema.Types.ObjectId, ref: 'Enquiry' },
    sentBy: { type: Schema.Types.ObjectId, ref: 'User' },
    media: {
      type: new Schema<MessageMedia>({ id: String, mimeType: String, filename: String, caption: String }, { _id: false, id: false }),
      default: undefined,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

messageLogSchema.index({ to: 1, createdAt: -1 });
messageLogSchema.index({ enquiryId: 1, createdAt: 1 });
// Chat view: a WhatsApp thread is looked up by number as well as by enquiry
// (the very first message of a WhatsApp-initiated chat predates its enquiry).
messageLogSchema.index({ channel: 1, from: 1, createdAt: -1 });
messageLogSchema.index({ channel: 1, to: 1, createdAt: -1 });
// Meta's message IDs are globally unique, so this doubles as the dedupe key
// for webhook redeliveries of the same inbound message.
messageLogSchema.index(
  { providerMessageId: 1 },
  { unique: true, partialFilterExpression: { providerMessageId: { $type: 'string' } } }
);

const MessageLog = mongoose.model<IMessageLog>('MessageLog', messageLogSchema);
export default MessageLog;

export type MessageLogEntry = {
  channel: IMessageLog['channel'];
  to: string;
  subject?: string;
  preview: string;
  status: IMessageLog['status'];
  error?: string;
  direction?: MessageDirection;
  from?: string;
  providerMessageId?: string;
  messageType?: string;
  templateName?: string;
  deliveryStatus?: DeliveryStatus;
  enquiryId?: mongoose.Types.ObjectId | string;
  sentBy?: mongoose.Types.ObjectId | string;
  media?: MessageMedia;
};

/**
 * Best-effort write: a logging failure must never turn a delivered message
 * into a reported failure, so errors are swallowed here.
 */
export const logMessage = async (entry: MessageLogEntry): Promise<IMessageLog | null> => {
  try {
    return await MessageLog.create({ ...entry, preview: (entry.preview || '').slice(0, 1000) });
  } catch (error) {
    console.error('Failed to write message log:', error);
    return null;
  }
};

// Strip an HTML email body down to readable text for the log preview.
export const htmlToPreview = (html: string): string =>
  html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#8377;|&#x20b9;/gi, '₹')
    .replace(/\s+/g, ' ')
    .trim();
