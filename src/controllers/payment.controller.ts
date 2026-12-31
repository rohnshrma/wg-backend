import { Request, Response } from 'express';
import Payment, { IPayment } from '../models/Payment';
import Installment from '../models/Installment';
import Student, { IStudent } from '../models/Student';
import Counter from '../models/Counter';
import DeletedPayment from '../models/DeletedPayment';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { NotificationService } from '../services/notificationService';
import { generateAndUploadReceipt } from '../utils/generateReceiptPdf';
import { calculateInstallments, getPagination } from '../utils/helpers';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/apiError';

const assertOwnsStudentRecord = async (req: Request, studentId: string): Promise<void> => {
  if (req.user!.role === 'admin') return;

  const student = await Student.findById(studentId).select('userId');
  if (!student) throw new NotFoundError('Student not found');
  if (student.userId.toString() !== req.user!._id.toString()) {
    throw new ForbiddenError('You can only view your own records');
  }
};

/**
 * Shared core for "money changes hands": creates the Payment record (with
 * a receipt number + best-effort PDF receipt), updates the student's
 * running balance, and fires the payment-received notification. Used by
 * both direct payment recording and installment settlement so the two
 * flows can't drift out of sync with each other.
 */
export const recordPaymentAndNotify = async (params: {
  student: IStudent & { _id: any };
  courseId: any;
  amount: number;
  paymentMode: 'full' | 'emi';
  paymentMethod: string;
  transactionId?: string;
  notes?: string;
  paymentDate?: Date;
  recordedBy: any;
}): Promise<IPayment> => {
  const { student, courseId, amount, paymentMode, paymentMethod, transactionId, notes, paymentDate, recordedBy } = params;

  const receiptNumber = await (Counter as any).getNextReceiptNumber();

  student.totalPaid += amount;
  student.pendingAmount = student.courseFees - student.totalPaid;
  await student.save();

  const courseName = (student.courseId as any)?.title || 'your course';

  const receiptUrl = await generateAndUploadReceipt({
    receiptNumber,
    studentName: student.fullName,
    admissionId: student.admissionId,
    courseName,
    amount,
    paymentMethod,
    transactionId,
    paymentDate: paymentDate || new Date(),
    totalPaid: student.totalPaid,
    pendingAmount: student.pendingAmount,
  });

  const payment = await Payment.create({
    studentId: student._id,
    courseId,
    amount,
    paymentMode,
    paymentMethod,
    transactionId,
    receiptNumber,
    receiptUrl: receiptUrl || undefined,
    notes,
    recordedBy,
    paymentDate: paymentDate || new Date(),
  });

  NotificationService.paymentReceived(
    student.email,
    student.studentContactNumber,
    student.fullName,
    amount,
    receiptNumber,
    courseName,
    student.pendingAmount
  ).catch((error) => {
    console.error('Failed to send payment-received notification:', error);
  });

  return payment;
};

/**
 * When a lump payment is recorded (as opposed to settling one specific
 * installment via markInstallmentPaid), apply it against the student's
 * oldest pending/overdue installments in order, marking each fully paid
 * while the amount covers it. The schema has no concept of a
 * partially-paid installment, so a leftover that doesn't fully cover the
 * next installment is left unapplied at the per-installment level —
 * UNLESS the student's overall balance is now fully settled (their
 * payments just didn't line up evenly with installment boundaries), in
 * which case every remaining installment is marked paid too, since
 * nothing is actually still owed.
 */
export const applyPaymentToInstallments = async (
  studentId: any,
  paymentId: any,
  amount: number,
  studentIsFullyPaid: boolean
): Promise<string[]> => {
  const installments = await Installment.find({
    studentId,
    status: { $in: ['pending', 'overdue'] },
  }).sort({ installmentNumber: 1 });

  let remaining = amount;
  const settledIds: string[] = [];

  for (const installment of installments) {
    if (!studentIsFullyPaid && remaining < installment.amount) break;

    installment.status = 'paid';
    installment.paidDate = new Date();
    installment.paymentId = paymentId;
    await installment.save();

    remaining -= installment.amount;
    settledIds.push(installment._id.toString());
  }

  return settledIds;
};

export const getAllPayments = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { page, limit, skip } = getPagination(req.query.page, req.query.limit, 10);

  const total = await Payment.countDocuments();
  const payments = await Payment.find()
    .populate('studentId', 'fullName admissionId')
    .populate('courseId', 'title')
    .populate('recordedBy', 'email')
    .sort({ paymentDate: -1 })
    .skip(skip)
    .limit(limit);

  sendResponse(res, {
    message: 'Payments fetched',
    data: payments,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

/**
 * @desc    Export all payments as CSV
 * @route   GET /api/payments/export
 * @access  Admin
 */
export const exportPayments = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  const payments = await Payment.find()
    .populate('studentId', 'fullName admissionId')
    .populate('courseId', 'title')
    .sort({ paymentDate: -1 });

  const escapeCsv = (value: string) => `"${String(value).replace(/"/g, '""')}"`;

  const header = ['Receipt #', 'Student', 'Admission ID', 'Course', 'Amount', 'Method', 'Transaction ID', 'Date'];
  const rows = payments.map((p) => {
    const student = p.studentId as any;
    const course = p.courseId as any;
    return [
      p.receiptNumber,
      student?.fullName || '',
      student?.admissionId || '',
      course?.title || '',
      p.amount,
      p.paymentMethod,
      p.transactionId || '',
      p.paymentDate.toISOString().slice(0, 10),
    ]
      .map((v) => escapeCsv(String(v)))
      .join(',');
  });

  const csv = [header.map(escapeCsv).join(','), ...rows].join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="payments-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

export const getStudentPayments = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  await assertOwnsStudentRecord(req, req.params.id as string);

  const payments = await Payment.find({ studentId: req.params.id })
    .populate('courseId', 'title')
    .sort({ paymentDate: -1 });

  sendResponse(res, { message: 'Student payments fetched', data: payments });
});

export const recordPayment = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { studentId, courseId, amount, paymentMode, paymentMethod, transactionId, notes, paymentDate } = req.body;

  if (!amount || amount <= 0) throw new BadRequestError('Amount must be greater than 0');
  if (!paymentMethod) throw new BadRequestError('Payment method is required');

  const student = await Student.findById(studentId).populate('courseId', 'title');
  if (!student) throw new NotFoundError('Student not found');

  if (amount > student.pendingAmount) {
    throw new BadRequestError(
      `Amount exceeds the pending balance of ₹${student.pendingAmount.toLocaleString('en-IN')}`
    );
  }

  const payment = await recordPaymentAndNotify({
    student,
    courseId: courseId || student.courseId,
    amount,
    paymentMode: paymentMode || student.paymentMode,
    paymentMethod,
    transactionId,
    notes,
    paymentDate: paymentDate ? new Date(paymentDate) : undefined,
    recordedBy: req.user!._id,
  });

  const settledInstallmentIds = await applyPaymentToInstallments(
    student._id,
    payment._id,
    amount,
    student.pendingAmount <= 0
  );

  sendResponse(res, {
    statusCode: 201,
    message: settledInstallmentIds.length
      ? `Payment recorded and ${settledInstallmentIds.length} installment(s) marked paid`
      : 'Payment recorded',
    data: { ...payment.toObject(), settledInstallmentIds },
  });
});

/**
 * @desc    Delete a payment recorded by mistake, and reinstate its amount
 *          as pending. Exactly reverses recordPaymentAndNotify +
 *          applyPaymentToInstallments: subtracts it from totalPaid
 *          (pendingAmount recomputed by the save hook) and reopens the
 *          installments it settled. A full copy is kept in DeletedPayment
 *          with the reason. The student is not notified.
 * @route   DELETE /api/payments/:id
 * @access  Admin
 */
export const deletePayment = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { reason } = req.body;

  const payment = await Payment.findById(req.params.id);
  if (!payment) throw new NotFoundError('Payment not found');

  if (payment.paymentMethod === 'upi_autopay') {
    // That money really was debited via Razorpay — deleting the row would
    // just make our books disagree with the bank. Refund it on Razorpay.
    throw new BadRequestError(
      'AutoPay payments were actually collected through Razorpay and cannot be deleted here — refund it from the Razorpay dashboard instead'
    );
  }

  const student = await Student.findById(payment.studentId);
  if (!student) throw new NotFoundError('Student not found');

  const installments = await Installment.find({ paymentId: payment._id });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  await DeletedPayment.create({
    originalPaymentId: payment._id,
    studentId: student._id,
    receiptNumber: payment.receiptNumber,
    amount: payment.amount,
    snapshot: payment.toObject(),
    reason,
    deletedBy: req.user!._id,
    reopenedInstallmentIds: installments.map((i) => i._id),
  });

  for (const installment of installments) {
    installment.status = installment.dueDate < startOfToday ? 'overdue' : 'pending';
    installment.paidDate = undefined;
    installment.paymentId = undefined;
    installment.receiptUrl = undefined;
    await installment.save();
  }

  student.totalPaid = Math.max(0, student.totalPaid - payment.amount);
  await student.save();

  await payment.deleteOne();

  sendResponse(res, {
    message: `Payment ${payment.receiptNumber} deleted — ₹${payment.amount.toLocaleString('en-IN')} is pending again${
      installments.length ? ` and ${installments.length} installment(s) reopened` : ''
    }`,
    data: {
      totalPaid: student.totalPaid,
      pendingAmount: student.pendingAmount,
      reopenedInstallments: installments.length,
    },
  });
});

/**
 * @desc    Send (or regenerate + send) a payment's receipt via email or WhatsApp
 * @route   POST /api/payments/:id/send-receipt
 * @access  Admin
 */
export const sendPaymentReceipt = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { channel } = req.body;
  if (channel !== 'email' && channel !== 'whatsapp') {
    throw new BadRequestError('channel must be "email" or "whatsapp"');
  }

  const payment = await Payment.findById(req.params.id)
    .populate('studentId', 'fullName email studentContactNumber')
    .populate('courseId', 'title');
  if (!payment) throw new NotFoundError('Payment not found');

  const student = payment.studentId as any;
  const course = payment.courseId as any;
  const courseName = course?.title || 'your course';

  if (channel === 'email' && !student?.email) {
    throw new BadRequestError('This student has no email on file');
  }
  if (channel === 'whatsapp' && !student?.studentContactNumber) {
    throw new BadRequestError('This student has no phone number on file');
  }

  let receiptUrl: string | undefined = payment.receiptUrl;
  if (!receiptUrl) {
    const studentDoc = await Student.findById(student._id);
    const generatedUrl = await generateAndUploadReceipt({
      receiptNumber: payment.receiptNumber,
      studentName: student.fullName,
      admissionId: studentDoc?.admissionId,
      courseName,
      amount: payment.amount,
      paymentMethod: payment.paymentMethod,
      transactionId: payment.transactionId,
      paymentDate: payment.paymentDate,
      totalPaid: studentDoc?.totalPaid ?? payment.amount,
      pendingAmount: studentDoc?.pendingAmount ?? 0,
    });
    if (!generatedUrl) {
      throw new BadRequestError('Could not generate the receipt PDF. Please try again.');
    }
    receiptUrl = generatedUrl;
    payment.receiptUrl = receiptUrl;
    await payment.save();
  }

  const sent = await NotificationService.sendReceipt(
    channel,
    student.email,
    student.studentContactNumber,
    student.fullName,
    payment.receiptNumber,
    receiptUrl,
    courseName,
    payment.amount
  );

  if (!sent) {
    throw new BadRequestError(
      `Failed to send the receipt via ${channel === 'email' ? 'email' : 'WhatsApp'}. Check that it's configured correctly and try again.`
    );
  }

  sendResponse(res, { message: `Receipt sent via ${channel === 'email' ? 'email' : 'WhatsApp'}` });
});

export const getInstallments = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  await assertOwnsStudentRecord(req, req.params.id as string);

  const installments = await Installment.find({ studentId: req.params.id })
    .sort({ installmentNumber: 1 });

  sendResponse(res, { message: 'Installments fetched', data: installments });
});

/**
 * @desc    Generate an installment plan for a student's remaining balance
 * @route   POST /api/payments/installments/student/:id/generate
 * @access  Admin
 */
export const generateInstallmentPlan = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const {
    numberOfInstallments,
    startDate,
    intervalDays,
    // Covers the common "admission fee paid up front" case: the student
    // just handed over a specific amount (not necessarily an equal share)
    // as installment #1, right now. The rest of the balance still splits
    // evenly across the remaining installments.
    firstInstallmentAmount,
    firstInstallmentPaid,
    paymentMethod,
    transactionId,
  } = req.body;

  if (!numberOfInstallments || numberOfInstallments < 1) {
    throw new BadRequestError('numberOfInstallments must be at least 1');
  }

  const student = await Student.findById(req.params.id).populate('courseId', 'title');
  if (!student) throw new NotFoundError('Student not found');

  const existing = await Installment.countDocuments({ studentId: student._id });
  if (existing > 0) {
    throw new BadRequestError('An installment plan already exists for this student');
  }

  if (student.pendingAmount <= 0) {
    throw new BadRequestError('Student has no pending balance to schedule');
  }

  const firstDueDate = startDate ? new Date(startDate) : new Date();
  const interval = intervalDays || 30;
  const hasCustomFirst = firstInstallmentAmount !== undefined && firstInstallmentAmount !== null;

  let installmentsToInsert: Array<{
    studentId: any;
    installmentNumber: number;
    amount: number;
    dueDate: Date;
    status: 'pending' | 'paid';
    paidDate?: Date;
    paymentId?: any;
  }>;

  if (hasCustomFirst) {
    if (firstInstallmentAmount <= 0 || firstInstallmentAmount > student.pendingAmount) {
      throw new BadRequestError(
        `First installment amount must be between ₹1 and the pending balance of ₹${student.pendingAmount.toLocaleString('en-IN')}`
      );
    }

    const remainingCount = numberOfInstallments - 1;
    const remainingTotal = student.pendingAmount - firstInstallmentAmount;

    if (remainingCount === 0 && remainingTotal !== 0) {
      throw new BadRequestError(
        'With only 1 installment, the first installment amount must equal the full pending balance'
      );
    }
    if (remainingCount > 0 && remainingTotal <= 0) {
      throw new BadRequestError(
        'Nothing left to split across the remaining installments — reduce the first installment amount or the number of installments'
      );
    }

    let firstPaymentId: any;
    if (firstInstallmentPaid) {
      if (!paymentMethod) {
        throw new BadRequestError('paymentMethod is required when the first installment is already paid');
      }
      const payment = await recordPaymentAndNotify({
        student,
        courseId: student.courseId,
        amount: firstInstallmentAmount,
        paymentMode: numberOfInstallments === 1 ? 'full' : 'emi',
        paymentMethod,
        transactionId,
        recordedBy: req.user!._id,
      });
      firstPaymentId = payment._id;
    }

    installmentsToInsert = [
      {
        studentId: student._id,
        installmentNumber: 1,
        amount: firstInstallmentAmount,
        dueDate: firstDueDate,
        status: firstInstallmentPaid ? 'paid' : 'pending',
        ...(firstInstallmentPaid && { paidDate: new Date(), paymentId: firstPaymentId }),
      },
    ];

    if (remainingCount > 0) {
      const amounts = calculateInstallments(remainingTotal, remainingCount);
      amounts.forEach((amount, i) => {
        installmentsToInsert.push({
          studentId: student._id,
          installmentNumber: i + 2,
          amount,
          dueDate: new Date(firstDueDate.getTime() + (i + 1) * interval * 24 * 60 * 60 * 1000),
          status: 'pending',
        });
      });
    }
  } else {
    const amounts = calculateInstallments(student.pendingAmount, numberOfInstallments);
    installmentsToInsert = amounts.map((amount, i) => ({
      studentId: student._id,
      installmentNumber: i + 1,
      amount,
      dueDate: new Date(firstDueDate.getTime() + i * interval * 24 * 60 * 60 * 1000),
      status: 'pending',
    }));
  }

  const installments = await Installment.insertMany(installmentsToInsert);

  sendResponse(res, { statusCode: 201, message: 'Installment plan generated', data: installments });
});

/**
 * @desc    Change an unpaid installment's due date (admin)
 * @route   PATCH /api/payments/installments/:id/due-date
 * @access  Private/Admin
 *
 * Status follows the new date: a date in the past makes it overdue, today
 * or later makes it pending. The reminder flag is reset so the daily
 * reminders job treats it as a fresh date (it still skips DND/muted
 * students as before).
 */
export const updateInstallmentDueDate = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const installment = await Installment.findById(req.params.id);
  if (!installment) throw new NotFoundError('Installment not found');

  if (installment.status === 'paid') {
    throw new BadRequestError("This installment is already paid, so its due date can't be changed");
  }

  const dueDate = new Date(req.body.dueDate);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  installment.dueDate = dueDate;
  installment.status = dueDate < startOfToday ? 'overdue' : 'pending';
  installment.reminderSent = false;
  installment.reminderSentAt = undefined;
  await installment.save();

  sendResponse(res, { message: 'Due date updated', data: { installment } });
});

export const markInstallmentPaid = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { paymentMethod, transactionId } = req.body;
  if (!paymentMethod) throw new BadRequestError('Payment method is required');

  const installment = await Installment.findById(req.params.id);
  if (!installment) throw new NotFoundError('Installment not found');

  if (installment.status === 'paid') {
    throw new BadRequestError('Installment is already paid');
  }

  const student = await Student.findById(installment.studentId).populate('courseId', 'title');
  if (!student) throw new NotFoundError('Student not found');

  // An out-of-band payment (e.g. a lump sum recorded directly) can already
  // have settled some or all of this installment's face-value amount
  // without that payment lining up on installment boundaries. Never collect
  // more than what's actually still owed.
  if (student.pendingAmount <= 0) {
    installment.status = 'paid';
    installment.paidDate = new Date();
    await installment.save();

    sendResponse(res, {
      message: 'Installment marked as paid (already settled by an earlier payment)',
      data: { installment },
    });
    return;
  }

  const amountToCollect = Math.min(installment.amount, student.pendingAmount);

  const payment = await recordPaymentAndNotify({
    student,
    courseId: student.courseId,
    amount: amountToCollect,
    paymentMode: 'emi',
    paymentMethod,
    transactionId,
    recordedBy: req.user!._id,
  });

  installment.status = 'paid';
  installment.paidDate = new Date();
  installment.paymentId = payment._id as any;
  await installment.save();

  sendResponse(res, { message: 'Installment marked as paid', data: { installment, payment } });
});
