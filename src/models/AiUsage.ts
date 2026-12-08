import mongoose, { Document, Schema } from 'mongoose';

/** One row per Claude API call: tokens and cost, for the monthly cap. */
export interface IAiUsage extends Document {
  enquiryId: mongoose.Types.ObjectId;
  modelName: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costInr: number;
  month: string; // "2026-12"
  createdAt: Date;
}

const aiUsageSchema = new Schema<IAiUsage>(
  {
    enquiryId: { type: Schema.Types.ObjectId, ref: 'Enquiry', index: true },
    modelName: { type: String, required: true },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    cacheReadTokens: { type: Number, default: 0 },
    costInr: { type: Number, default: 0 },
    month: { type: String, required: true, index: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export default mongoose.model<IAiUsage>('AiUsage', aiUsageSchema);
