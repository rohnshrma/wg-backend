import mongoose, { Document, Schema, Types } from 'mongoose';

/**
 * A browser/phone that asked for push notifications (Web Push). One user can
 * have several (phone + laptop). The endpoint is unique per browser install;
 * dead ones (404/410 from the push service) are deleted when a send fails.
 */
export interface IPushSubscription extends Document {
  userId: Types.ObjectId;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
  lastSuccessAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const pushSubscriptionSchema = new Schema<IPushSubscription>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    endpoint: { type: String, required: true, unique: true, maxlength: 2000 },
    keys: {
      p256dh: { type: String, required: true, maxlength: 300 },
      auth: { type: String, required: true, maxlength: 100 },
    },
    userAgent: { type: String, maxlength: 400 },
    lastSuccessAt: Date,
  },
  { timestamps: true }
);

const PushSubscription = mongoose.model<IPushSubscription>('PushSubscription', pushSubscriptionSchema);
export default PushSubscription;
