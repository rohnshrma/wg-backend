import { z } from 'zod';

// Accepts every field/alias name the controller reads (fullName vs
// firstName/lastName/name, parentContactNumber vs parentPhone, etc.) so
// existing frontend payloads keep working; adds real type/format checks
// where mongoose previously would have only failed at save time.
export const studentProfileSchema = z.object({
  fullName: z.string().trim().min(1).optional(),
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
  name: z.string().trim().optional(),
  dateOfBirth: z.union([z.string(), z.date()]).optional(),
  gender: z.enum(['male', 'female', 'other']).optional(),
  photoUrl: z.string().trim().optional(),
  aadhaarUrl: z.string().trim().optional(),
  fatherName: z.string().trim().optional(),
  motherName: z.string().trim().optional(),
  parentName: z.string().trim().optional(),
  parentContactNumber: z.string().trim().optional(),
  parentPhone: z.string().trim().optional(),
  studentContactNumber: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  email: z.string().trim().toLowerCase().email('Please provide a valid email').optional(),
  address: z
    .union([
      z.string(),
      z.object({
        street: z.string().trim().optional(),
        city: z.string().trim().optional(),
        state: z.string().trim().optional(),
        pincode: z.string().trim().optional(),
      }),
    ])
    .optional(),
  city: z.string().trim().optional(),
  state: z.string().trim().optional(),
  pincode: z.string().trim().optional(),
  qualification: z.string().trim().optional(),
  courseId: z.string().trim().optional(),
  courseFees: z.coerce.number().min(0).optional(),
  joiningDate: z.union([z.string(), z.date()]).optional(),
  paymentMode: z.enum(['full', 'emi']).optional(),
});

export const pauseStudentSchema = z.object({
  category: z.enum(['fee_payment', 'policy_violation', 'other'], {
    errorMap: () => ({ message: 'A pause category is required' }),
  }),
  reason: z.string().trim().min(1, 'A reason for pausing this account is required'),
  emailSubject: z.string().trim().min(1, 'Email subject is required'),
  emailMessage: z.string().trim().min(1, 'Email message is required'),
});

export const resumeStudentSchema = z.object({
  // Defaults to true so a fee_payment pause can't be lifted without the
  // payment being accounted for. Set false when the payment was already
  // recorded through the normal Record Payment flow (or is being waived)
  // — recording it twice would double-count the student's totalPaid.
  recordPayment: z.boolean().optional(),
  amount: z.coerce.number().positive('Amount must be greater than 0').optional(),
  paymentMethod: z.enum(['upi', 'cash', 'bank_transfer', 'other']).optional(),
  transactionId: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export const setNotificationsMutedSchema = z.object({
  muted: z.boolean({ required_error: 'muted (true/false) is required' }),
});

export const cancelAdmissionSchema = z
  .object({
    reason: z.string().trim().min(1, 'A reason for cancelling this admission is required'),
    sendEmail: z.boolean().optional(),
    emailSubject: z.string().trim().optional(),
    emailMessage: z.string().trim().optional(),
  })
  .refine((d) => !d.sendEmail || (d.emailSubject && d.emailMessage), {
    message: 'Email subject and message are required when sending a notice',
    path: ['emailMessage'],
  });

// PATCH /api/students/:id/checklist — the admin ticks or unticks one subtopic.
export const topicChecklistSchema = z.object({
  key: z.string().trim().min(1).max(600),
  done: z.boolean(),
});
