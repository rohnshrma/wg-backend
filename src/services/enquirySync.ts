import { ILead } from '../models/Lead';
import { afterEnquiryCreated, createIntakeEnquiry } from './enquiryIntake';

/**
 * Mirrors a newly-submitted website Lead into the admissions CRM's Enquiry
 * pipeline so counsellors see it without anyone re-keying it, then starts
 * the WhatsApp first contact. Fire-and-forget from submitInquiry: a sync
 * failure must never block the visitor-facing lead save, since Lead is
 * still the source of truth.
 */
export const createEnquiryFromLead = async (lead: ILead): Promise<void> => {
  const result = await createIntakeEnquiry({
    name: lead.name,
    mobile: lead.phone,
    course: lead.courseInterested,
    email: lead.email,
    remarks: lead.message,
    source: 'website',
    sourceDetails: { leadChannel: 'website' },
    note: `Auto-created from website lead (${lead.source})`,
  });

  if (!result.created) {
    if (result.reason === 'invalid_mobile') {
      console.error(`Lead ${lead._id}: phone "${lead.phone}" is not a valid 10-digit Indian mobile number, skipped enquiry sync`);
    } else if (result.reason === 'no_admin') {
      console.error(`Lead ${lead._id}: no active admin found to own the auto-created enquiry, skipped enquiry sync`);
    }
    // 'duplicate': already being worked in the pipeline. Don't create a
    // second card or re-send the first message.
    return;
  }

  // submitInquiry already created the in-app "New Inquiry" notification.
  await afterEnquiryCreated(result.enquiry, { notifyAdminsInApp: false });
};
