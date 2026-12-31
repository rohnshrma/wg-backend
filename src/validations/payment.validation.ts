import { z } from 'zod';

export const deletePaymentSchema = z.object({
  reason: z.string().trim().min(1, 'A reason for deleting this payment is required'),
});

// A calendar date from the admin date picker ("2027-01-15"), or a full ISO timestamp.
export const installmentDueDateSchema = z.object({
  dueDate: z
    .string()
    .trim()
    .refine((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(new Date(v).getTime()), "Enter a valid due date"),
});
