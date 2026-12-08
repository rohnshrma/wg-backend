import mongoose, { Document, Schema } from 'mongoose';

export const ENQUIRY_STAGES = [
  'new_enquiry',
  'follow_up',
  'demo_scheduled',
  'demo_done',
  'admitted',
  'cancelled',
] as const;

export const ENQUIRY_SOURCES = [
  'justdial',
  'offline_marketing',
  'website',
  'google_maps',
  // WhatsApp-initiated: the person messaged our WhatsApp number first.
  'whatsapp',
] as const;

export const WORKING_STATUSES = ['student', 'working', 'fresher', 'other'] as const;

export type EnquiryStage = (typeof ENQUIRY_STAGES)[number];
export type EnquirySource = (typeof ENQUIRY_SOURCES)[number];
export type WorkingStatus = (typeof WORKING_STATUSES)[number];

export interface IStageHistoryEntry {
  fromStage: EnquiryStage | null;
  toStage: EnquiryStage;
  changedBy: mongoose.Types.ObjectId;
  changedAt: Date;
  note?: string;
}

export interface IEnquiry extends Document {
  name: string;
  course: string;
  education?: string;
  workingStatus?: WorkingStatus;
  mobile: string;
  email?: string;
  remarks?: string;
  enquiryDate: Date;
  source: EnquirySource;
  stage: EnquiryStage;
  stageHistory: IStageHistoryEntry[];
  // Do Not Disturb for this enquirer (e.g. they replied STOP / "Not
  // interested" on WhatsApp). Absolute: enforced in the low-level senders,
  // so nothing is emailed or WhatsApped to this mobile/email while it's on.
  doNotDisturb: boolean;
  doNotDisturbAt?: Date;
  doNotDisturbReason?: string;
  // Where an automatically-captured enquiry came from (Justdial SMS/email,
  // website form, WhatsApp chat). Empty for enquiries typed in by staff.
  sourceDetails?: {
    leadChannel?: 'sms' | 'email' | 'sms+email' | 'website' | 'whatsapp';
    justdialCategory?: string;
    area?: string;
    searchedAt?: Date;
  };
  // The automatic first WhatsApp message. `pending` means it's queued; the
  // send claims it atomically (pending -> sending) so it can't go out twice.
  firstContact?: {
    status: 'pending' | 'sending' | 'sent' | 'skipped' | 'failed';
    templateName?: string;
    params?: string[];
    queuedAt?: Date;
    sentAt?: Date;
    messageId?: string;
    attempts: number;
    reason?: string;
  };
  // WhatsApp conversation state, for the staff chat view. `unread` counts
  // inbound messages since staff last opened the chat. `humanTakeover`
  // means a person is handling the chat: automatic replies (the M2
  // "Get details" helper now, the M3 AI assistant later) stay quiet.
  whatsapp?: {
    unread: number;
    lastMessageAt?: Date;
    lastMessagePreview?: string;
    lastMessageDirection?: 'inbound' | 'outbound';
    lastReadAt?: Date;
    humanTakeover?: { active: boolean; by?: mongoose.Types.ObjectId; at?: Date };
    aiPaused?: boolean;
    handoffReason?: string;
    followUpsSent?: number;
    lastFollowUpAt?: Date;
  };
  owner: mongoose.Types.ObjectId;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const enquirySchema = new Schema<IEnquiry>(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [120, 'Name cannot exceed 120 characters'],
    },
    course: {
      type: String,
      required: [true, 'Course is required'],
      trim: true,
      maxlength: [120, 'Course cannot exceed 120 characters'],
    },
    education: {
      type: String,
      trim: true,
      maxlength: [120, 'Education cannot exceed 120 characters'],
    },
    workingStatus: {
      type: String,
      enum: WORKING_STATUSES,
    },
    mobile: {
      type: String,
      required: [true, 'Mobile number is required'],
      trim: true,
      match: [/^[6-9]\d{9}$/, 'Please provide a valid 10-digit Indian mobile number'],
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    remarks: {
      type: String,
      trim: true,
      maxlength: [2000, 'Remarks cannot exceed 2000 characters'],
    },
    enquiryDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    source: {
      type: String,
      enum: ENQUIRY_SOURCES,
      required: [true, 'Source is required'],
    },
    stage: {
      type: String,
      enum: ENQUIRY_STAGES,
      default: 'new_enquiry',
      required: true,
    },
    stageHistory: [
      {
        _id: false,
        fromStage: { type: String, enum: [...ENQUIRY_STAGES, null], default: null },
        toStage: { type: String, enum: ENQUIRY_STAGES, required: true },
        changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        changedAt: { type: Date, default: Date.now },
        note: { type: String, trim: true, maxlength: 500 },
      },
    ],
    doNotDisturb: { type: Boolean, default: false },
    doNotDisturbAt: Date,
    doNotDisturbReason: { type: String, trim: true, maxlength: 300 },
    sourceDetails: {
      leadChannel: { type: String, enum: ['sms', 'email', 'sms+email', 'website', 'whatsapp'] },
      justdialCategory: { type: String, trim: true, maxlength: 200 },
      area: { type: String, trim: true, maxlength: 200 },
      searchedAt: Date,
    },
    firstContact: {
      status: { type: String, enum: ['pending', 'sending', 'sent', 'skipped', 'failed'] },
      templateName: String,
      params: [String],
      queuedAt: Date,
      sentAt: Date,
      messageId: String,
      attempts: { type: Number, default: 0 },
      reason: { type: String, maxlength: 500 },
    },
    whatsapp: {
      unread: { type: Number, default: 0 },
      lastMessageAt: Date,
      lastMessagePreview: { type: String, maxlength: 200 },
      lastMessageDirection: { type: String, enum: ['inbound', 'outbound'] },
      lastReadAt: Date,
      humanTakeover: {
        active: { type: Boolean, default: false },
        by: { type: Schema.Types.ObjectId, ref: 'User' },
        at: Date,
      },
      aiPaused: { type: Boolean, default: false },
      handoffReason: String,
      followUpsSent: { type: Number, default: 0 },
      lastFollowUpAt: Date,
    },
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true }
);

enquirySchema.index({ stage: 1, updatedAt: -1 });
enquirySchema.index({ owner: 1, stage: 1 });
enquirySchema.index({ mobile: 1 });
enquirySchema.index({ 'whatsapp.lastMessageAt': -1 });
enquirySchema.index({ source: 1 });
enquirySchema.index({ enquiryDate: -1 });
enquirySchema.index({ createdAt: -1 });
// The first-contact sweeper's query (pending/stuck sends).
enquirySchema.index({ 'firstContact.status': 1, 'firstContact.queuedAt': 1 });
// Powers the name/mobile/course search box. A text index ranks by relevance,
// but partial-word matching ("rah" → "Rahul") is the common CRM expectation,
// so the controller uses regex and this compound index just keeps the
// non-search filter paths fast.
enquirySchema.index({ name: 1, course: 1 });

const Enquiry = mongoose.model<IEnquiry>('Enquiry', enquirySchema);
export default Enquiry;
