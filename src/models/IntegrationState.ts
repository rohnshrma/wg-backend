import mongoose, { Document, Model, Schema } from 'mongoose';

/**
 * Last-run health of background integrations (Gmail watcher, SMS forwarder),
 * so the admin status page can say "last SMS 3 hours ago" or show the last
 * error, without digging through Render logs.
 */
export interface IIntegrationState extends Document {
  key: string;
  data: Record<string, unknown>;
  updatedAt: Date;
}

interface IntegrationStateModel extends Model<IIntegrationState> {
  record(key: string, patch: Record<string, unknown>): Promise<void>;
  read(key: string): Promise<Record<string, unknown>>;
}

const integrationStateSchema = new Schema<IIntegrationState, IntegrationStateModel>(
  {
    key: { type: String, required: true, unique: true },
    data: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false }
);

integrationStateSchema.statics.record = async function (key: string, patch: Record<string, unknown>) {
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`data.${k}`, v]));
  try {
    await this.updateOne({ key }, { $set: set }, { upsert: true });
  } catch (error) {
    console.error(`[integration-state] could not record ${key}:`, error);
  }
};

integrationStateSchema.statics.read = async function (key: string) {
  return ((await this.findOne({ key }).lean()) as any)?.data || {};
};

const IntegrationState = mongoose.model<IIntegrationState, IntegrationStateModel>('IntegrationState', integrationStateSchema);
export default IntegrationState;
