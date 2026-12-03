import mongoose, { Document, Schema } from 'mongoose';

// LOCAL = defined in code/DB but not yet submitted to Meta. The rest mirror
// Meta's own template statuses.
export const TEMPLATE_STATUSES = [
  'LOCAL',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'PAUSED',
  'DISABLED',
  'IN_APPEAL',
  'PENDING_DELETION',
  'DELETED',
  'LIMIT_EXCEEDED',
] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];
export type TemplateCategory = 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';

export interface IWhatsAppTemplate extends Document {
  name: string;
  language: string;
  purpose: string;
  requestedCategory: TemplateCategory;
  category?: TemplateCategory; // what Meta actually assigned
  body: string;
  bodyExample: string[];
  buttons: { type: 'QUICK_REPLY'; text: string }[];
  status: TemplateStatus;
  metaTemplateId?: string;
  rejectedReason?: string;
  submittedAt?: Date;
  lastSyncedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const whatsAppTemplateSchema = new Schema<IWhatsAppTemplate>(
  {
    name: { type: String, required: true, trim: true, match: /^[a-z0-9_]+$/ },
    language: { type: String, required: true, default: 'en' },
    purpose: { type: String, required: true },
    requestedCategory: { type: String, enum: ['UTILITY', 'MARKETING', 'AUTHENTICATION'], required: true },
    category: { type: String, enum: ['UTILITY', 'MARKETING', 'AUTHENTICATION'] },
    body: { type: String, required: true, maxlength: 1024 },
    bodyExample: [{ type: String }],
    buttons: [
      {
        _id: false,
        type: { type: String, enum: ['QUICK_REPLY'], default: 'QUICK_REPLY' },
        text: { type: String, required: true, maxlength: 25 },
      },
    ],
    status: { type: String, enum: TEMPLATE_STATUSES, default: 'LOCAL' },
    metaTemplateId: String,
    rejectedReason: String,
    submittedAt: Date,
    lastSyncedAt: Date,
  },
  { timestamps: true }
);

whatsAppTemplateSchema.index({ name: 1, language: 1 }, { unique: true });

const WhatsAppTemplate = mongoose.model<IWhatsAppTemplate>('WhatsAppTemplate', whatsAppTemplateSchema);
export default WhatsAppTemplate;
