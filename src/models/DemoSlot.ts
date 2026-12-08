import mongoose, { Document, Schema } from 'mongoose';

export interface IDemoBooking {
  enquiryId: mongoose.Types.ObjectId;
  bookedAt: Date;
  by: 'ai' | 'staff';
  reminded24h?: boolean;
  reminded2h?: boolean;
}

export interface IDemoSlot extends Document {
  startsAt: Date;
  durationMinutes: number;
  course?: string; // empty = any course
  seats: number;
  bookings: IDemoBooking[];
  host?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const demoSlotSchema = new Schema<IDemoSlot>(
  {
    startsAt: { type: Date, required: true, index: true },
    durationMinutes: { type: Number, default: 60, min: 15 },
    course: { type: String, trim: true },
    seats: { type: Number, default: 5, min: 1 },
    bookings: [
      {
        _id: false,
        enquiryId: { type: Schema.Types.ObjectId, ref: 'Enquiry', required: true },
        bookedAt: { type: Date, default: Date.now },
        by: { type: String, enum: ['ai', 'staff'], default: 'ai' },
        reminded24h: Boolean,
        reminded2h: Boolean,
      },
    ],
    host: { type: String, trim: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export default mongoose.model<IDemoSlot>('DemoSlot', demoSlotSchema);
