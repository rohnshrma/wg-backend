import mongoose, { Document, Schema } from 'mongoose';

/** Admin-editable answers the AI is allowed to use. Never put fees here. */
export interface IFaqEntry extends Document {
  topic: string;
  question: string;
  answer: string;
  isActive: boolean;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const faqEntrySchema = new Schema<IFaqEntry>(
  {
    topic: { type: String, required: true, trim: true, maxlength: 80, index: true },
    question: { type: String, required: true, trim: true, maxlength: 500 },
    answer: { type: String, required: true, trim: true, maxlength: 2000 },
    isActive: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export default mongoose.model<IFaqEntry>('FaqEntry', faqEntrySchema);
