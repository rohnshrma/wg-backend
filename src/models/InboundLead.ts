import mongoose, { Document, Schema } from 'mongoose';

/**
 * One row per Justdial lead message we received, kept raw as evidence and
 * for re-parsing:
 *  - `sms`: forwarded by the Android phone holding the WhatsApp-number SIM.
 *    Carries the real mobile number, so it can become an Enquiry.
 *  - `email`: Justdial's "instant email" (name, category, area, search
 *    time, but the mobile is hidden). Can't become an Enquiry on its own
 *    (Enquiry.mobile is required); it's merged into the enquiry its SMS
 *    created, matched on name + time window.
 *
 * Only Justdial messages are ever stored here: the SMS endpoint drops
 * anything from another sender before writing.
 */
export type InboundChannel = 'sms' | 'email';
export type ParseStatus = 'parsed' | 'failed';

export interface IParsedLead {
  name?: string;
  mobile?: string; // 10 digits
  category?: string; // Justdial category, e.g. "Data Analysis Training Centres"
  course?: string;
  area?: string;
  searchedAt?: Date;
}

export interface IInboundLead extends Document {
  provider: 'justdial';
  channel: InboundChannel;
  externalId: string; // gmail:<id> | sms:<sha256 of sender+text>
  sender?: string;
  subject?: string;
  rawText: string;
  receivedAt: Date;
  parseStatus: ParseStatus;
  parseError?: string;
  parsed?: IParsedLead;
  enquiryId?: mongoose.Types.ObjectId;
  mergedWith?: mongoose.Types.ObjectId; // the other half (sms <-> email)
  duplicateOfActiveEnquiry?: boolean;
  missingSmsAlertedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const inboundLeadSchema = new Schema<IInboundLead>(
  {
    provider: { type: String, enum: ['justdial'], default: 'justdial' },
    channel: { type: String, enum: ['sms', 'email'], required: true },
    externalId: { type: String, required: true, unique: true },
    sender: { type: String, trim: true, maxlength: 100 },
    subject: { type: String, maxlength: 500 },
    rawText: { type: String, required: true, maxlength: 20000 },
    receivedAt: { type: Date, required: true },
    parseStatus: { type: String, enum: ['parsed', 'failed'], required: true },
    parseError: { type: String, maxlength: 500 },
    parsed: {
      name: String,
      mobile: String,
      category: String,
      course: String,
      area: String,
      searchedAt: Date,
    },
    enquiryId: { type: Schema.Types.ObjectId, ref: 'Enquiry' },
    mergedWith: { type: Schema.Types.ObjectId, ref: 'InboundLead' },
    duplicateOfActiveEnquiry: Boolean,
    missingSmsAlertedAt: Date,
  },
  { timestamps: true }
);

inboundLeadSchema.index({ channel: 1, receivedAt: -1 });
inboundLeadSchema.index({ parseStatus: 1, createdAt: -1 });

const InboundLead = mongoose.model<IInboundLead>('InboundLead', inboundLeadSchema);
export default InboundLead;
