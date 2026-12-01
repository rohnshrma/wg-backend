import axios from 'axios';
import { getWhatsAppRuntime } from '../config/whatsapp';
import WhatsAppTemplate, { IWhatsAppTemplate, TEMPLATE_STATUSES, TemplateStatus } from '../models/WhatsAppTemplate';
import { TEMPLATE_DEFINITIONS } from '../whatsapp/templateDefinitions';
import { BadGatewayError, ConflictError, NotFoundError, ServiceUnavailableError } from '../utils/apiError';

/**
 * Insert any template definition that isn't in the DB yet. Existing rows are
 * left alone: once a template has been submitted, Meta's copy is the source
 * of truth and editing ours wouldn't change what Meta sends.
 */
export const seedTemplates = async (): Promise<number> => {
  let created = 0;
  for (const def of TEMPLATE_DEFINITIONS) {
    const result = await WhatsAppTemplate.updateOne(
      { name: def.name, language: def.language },
      {
        $setOnInsert: {
          name: def.name,
          language: def.language,
          purpose: def.purpose,
          requestedCategory: def.category,
          body: def.body,
          bodyExample: def.bodyExample,
          buttons: def.buttons.map((text) => ({ type: 'QUICK_REPLY', text })),
          status: 'LOCAL',
        },
      },
      { upsert: true }
    );
    if (result.upsertedCount) created += 1;
  }
  return created;
};

const requireWaba = async () => {
  const runtime = await getWhatsAppRuntime();
  if (!runtime.accessToken || !runtime.businessAccountId) {
    throw new ServiceUnavailableError(
      'WhatsApp is not configured: WHATSAPP_ACCESS_TOKEN and the WhatsApp Business Account ID are required'
    );
  }
  return runtime;
};

/** The Graph API request body for creating a template. */
export const toMetaTemplatePayload = (t: IWhatsAppTemplate) => ({
  name: t.name,
  language: t.language,
  category: t.requestedCategory,
  components: [
    {
      type: 'BODY',
      text: t.body,
      ...(t.bodyExample.length ? { example: { body_text: [t.bodyExample] } } : {}),
    },
    ...(t.buttons.length
      ? [{ type: 'BUTTONS', buttons: t.buttons.map((b) => ({ type: 'QUICK_REPLY', text: b.text })) }]
      : []),
  ],
});

const metaError = (error: any): string =>
  JSON.stringify(error?.response?.data?.error || error?.response?.data || error?.message).slice(0, 500);

/** Submit one template to Meta for review. Only LOCAL or REJECTED ones can be (re)submitted. */
export const submitTemplate = async (name: string): Promise<IWhatsAppTemplate> => {
  const runtime = await requireWaba();
  const template = await WhatsAppTemplate.findOne({ name });
  if (!template) throw new NotFoundError(`Template "${name}" not found`);
  if (!['LOCAL', 'REJECTED'].includes(template.status)) {
    throw new ConflictError(`Template "${name}" is already ${template.status} at Meta`);
  }
  try {
    const { data } = await axios.post(
      `${runtime.graphBase}/${runtime.businessAccountId}/message_templates`,
      toMetaTemplatePayload(template),
      { headers: { Authorization: `Bearer ${runtime.accessToken}` }, timeout: 15000 }
    );
    template.metaTemplateId = data?.id;
    template.status = (TEMPLATE_STATUSES as readonly string[]).includes(data?.status) ? data.status : 'PENDING';
    if (data?.category) template.category = data.category;
    template.rejectedReason = undefined;
    template.submittedAt = new Date();
    await template.save();
    return template;
  } catch (error) {
    throw new BadGatewayError(`Meta rejected the template submission: ${metaError(error)}`);
  }
};

/** Pull current status/category of every template from Meta into the DB. */
export const syncTemplates = async (): Promise<{ updated: number; unknownAtMeta: string[] }> => {
  const runtime = await requireWaba();
  let url: string | undefined =
    `${runtime.graphBase}/${runtime.businessAccountId}/message_templates?fields=id,name,language,status,category,rejected_reason&limit=100`;
  const remote: any[] = [];
  try {
    while (url) {
      const { data }: { data: any } = await axios.get(url, {
        headers: { Authorization: `Bearer ${runtime.accessToken}` },
        timeout: 15000,
      });
      remote.push(...(data?.data || []));
      url = data?.paging?.next;
    }
  } catch (error) {
    throw new BadGatewayError(`Could not fetch templates from Meta: ${metaError(error)}`);
  }

  let updated = 0;
  const unknownAtMeta: string[] = [];
  for (const r of remote) {
    const status = (TEMPLATE_STATUSES as readonly string[]).includes(r.status) ? (r.status as TemplateStatus) : undefined;
    const res = await WhatsAppTemplate.updateOne(
      { name: r.name, language: r.language },
      {
        $set: {
          metaTemplateId: r.id,
          ...(status ? { status } : {}),
          ...(r.category ? { category: r.category } : {}),
          rejectedReason: r.rejected_reason && r.rejected_reason !== 'NONE' ? r.rejected_reason : undefined,
          lastSyncedAt: new Date(),
        },
      }
    );
    if (res.matchedCount) updated += 1;
    else unknownAtMeta.push(`${r.name} (${r.language})`);
  }
  return { updated, unknownAtMeta };
};

/** Applies Meta's `message_template_status_update` / `template_category_update` webhooks. */
export const applyTemplateWebhook = async (field: string, value: any): Promise<void> => {
  const filter = value?.message_template_id
    ? { $or: [{ metaTemplateId: String(value.message_template_id) }, { name: value.message_template_name, language: value.message_template_language }] }
    : { name: value?.message_template_name, language: value?.message_template_language };
  if (field === 'message_template_status_update') {
    const status = (TEMPLATE_STATUSES as readonly string[]).includes(value?.event) ? value.event : undefined;
    if (!status) return;
    await WhatsAppTemplate.updateOne(filter, {
      $set: {
        status,
        rejectedReason: value?.reason && value.reason !== 'NONE' ? value.reason : undefined,
        lastSyncedAt: new Date(),
      },
    });
  } else if (field === 'template_category_update' && value?.new_category) {
    await WhatsAppTemplate.updateOne(filter, { $set: { category: value.new_category, lastSyncedAt: new Date() } });
  }
};
