import mongoose, { Document, Schema } from 'mongoose';

// From the brief. Editable per business in settings.
export const DEFAULT_JUSTDIAL_CATEGORY_MAP = [
  { category: 'Data Analysis Training Centres', course: 'Data Analytics' },
  { category: 'Ms Excel Training Institutes', course: 'Excel / Power BI' },
  { category: 'Artificial Intelligence Training Centres', course: 'AI' },
  { category: 'Computer Coding Classes', course: 'Python / MERN' },
];

/**
 * Per-business WhatsApp configuration. Non-secret, admin-editable values
 * live here rather than in code, so the multi-tenant branch can later key
 * this document by tenant instead of the fixed 'default' key. Secrets (access
 * token, app secret, verify token) stay in env vars only and never in the DB.
 *
 * `enabled` is the master switch: while it's off, nothing at all is sent on
 * WhatsApp (sends are logged as failed with reason 'disabled'). It starts
 * off, so deploying this code changes nothing until an admin turns it on.
 */
export interface IWhatsAppSettings extends Document {
  key: string;
  enabled: boolean;
  // Overrides for WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_BUSINESS_ACCOUNT_ID.
  phoneNumberId?: string;
  businessAccountId?: string;
  displayNumber?: string;
  // Staff numbers that get new-enquiry alerts (digits, country code first).
  adminAlertNumbers: string[];
  templateLanguage: string;
  // Send the first WhatsApp template automatically to every new enquiry
  // (still subject to `enabled` and DND).
  autoFirstContact: boolean;
  // SMS sender IDs that count as Justdial (e.g. the "XX-JUSTDL"-style ID shown
  // on the forwarder phone). Matched case-insensitively on the part after
  // any "XX-" prefix. Empty = every forwarded SMS is refused unstored.
  justdialSmsSenders: string[];
  // Justdial category -> course. A category not listed is "generic" and gets
  // the generic which-course template.
  justdialCategoryMap: { category: string; course: string }[];
  aiEnabled: boolean;
  aiMonthlyCapInr: number;
  usdToInr: number;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const whatsAppSettingsSchema = new Schema<IWhatsAppSettings>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    enabled: { type: Boolean, default: false },
    phoneNumberId: { type: String, trim: true },
    businessAccountId: { type: String, trim: true },
    displayNumber: { type: String, trim: true },
    adminAlertNumbers: [{ type: String, trim: true, match: [/^\d{11,15}$/, 'Use digits only, with country code'] }],
    templateLanguage: { type: String, default: 'en', trim: true },
    autoFirstContact: { type: Boolean, default: true },
    justdialSmsSenders: [{ type: String, trim: true, maxlength: 40 }],
    justdialCategoryMap: {
      type: [
        {
          _id: false,
          category: { type: String, required: true, trim: true, maxlength: 200 },
          course: { type: String, required: true, trim: true, maxlength: 120 },
        },
      ],
      default: () => DEFAULT_JUSTDIAL_CATEGORY_MAP.map((m) => ({ ...m })),
    },
    aiEnabled: { type: Boolean, default: false },
    aiMonthlyCapInr: { type: Number, default: 1000, min: 0 },
    usdToInr: { type: Number, default: 85, min: 1 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

const WhatsAppSettings = mongoose.model<IWhatsAppSettings>('WhatsAppSettings', whatsAppSettingsSchema);
export default WhatsAppSettings;

export const getWhatsAppSettings = async (): Promise<IWhatsAppSettings> => {
  const existing = await WhatsAppSettings.findOne({ key: 'default' });
  if (existing) return existing;
  try {
    return await WhatsAppSettings.create({ key: 'default' });
  } catch (error: any) {
    // Two first-time callers raced; the other one created it.
    if (error?.code === 11000) return (await WhatsAppSettings.findOne({ key: 'default' }))!;
    throw error;
  }
};
