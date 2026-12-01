import { Request, Response } from 'express';
import Student from '../models/Student';
import User from '../models/User';
import Counter from '../models/Counter';
import Notification from '../models/Notification';
import Course from '../models/Course';
import Payment, { IPayment } from '../models/Payment';
import Installment from '../models/Installment';
import Mandate from '../models/Mandate';
import MessageLog from '../models/MessageLog';
import { recordPaymentAndNotify, applyPaymentToInstallments } from './payment.controller';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { NotificationService } from '../services/notificationService';
import { notifyAdmins } from '../utils/notifyAdmins';
import { phoneSuffixPattern } from '../utils/doNotDisturb';
import { getPagination, calculateInstallments } from '../utils/helpers';
import {
  BadRequestError,
  NotFoundError,
  ForbiddenError,
} from '../utils/apiError';

/**
 * @desc    Get all students (paginated)
 * @route   GET /api/students
 * @access  Admin
 */
export const getAllStudents = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { page, limit, skip } = getPagination(req.query.page, req.query.limit, 10);
    const status = req.query.status as string;
    const search = req.query.search as string;
    const courseId = req.query.courseId as string;

    const query: Record<string, any> = {};

    if (status) query.status = status;
    if (courseId) query.courseId = courseId;
    if (search) {
      query.$or = [
        { fullName: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { admissionId: { $regex: search, $options: 'i' } },
      ];
    }

    const total = await Student.countDocuments(query);
    const students = await Student.find(query)
      .populate('courseId', 'title slug')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    sendResponse(res, {
      message: 'Students fetched successfully',
      data: students,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  }
);

/**
 * @desc    Get student by ID
 * @route   GET /api/students/:id
 * @access  Admin or Self
 */
export const getStudentById = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findById(req.params.id)
      .populate('courseId')
      .populate('approvedBy', 'email');

    if (!student) {
      throw new NotFoundError('Student not found');
    }

    // Students can only view their own profile
    if (
      req.user!.role === 'student' &&
      student.userId.toString() !== req.user!._id.toString()
    ) {
      throw new ForbiddenError('You can only view your own profile');
    }

    sendResponse(res, {
      message: 'Student fetched successfully',
      data: student,
    });
  }
);

/**
 * @desc    Update own student profile (or create student record)
 * @route   PUT /api/students/profile
 * @access  Private (student)
 */
export const updateMyProfile = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    let student = await Student.findOne({ userId: req.user!._id });
    const course = req.body.courseId ? await Course.findById(req.body.courseId) : null;
    const fullName =
      req.body.fullName ||
      [req.body.firstName, req.body.lastName].filter(Boolean).join(' ').trim() ||
      req.body.name ||
      req.user!.email?.split('@')[0] ||
      'Student';

    const profilePayload = {
      fullName,
      dateOfBirth: req.body.dateOfBirth,
      gender: req.body.gender,
      photoUrl: req.body.photoUrl || '',
      aadhaarUrl: req.body.aadhaarUrl || '',
      fatherName: req.body.fatherName || req.body.parentName || '',
      motherName: req.body.motherName || '',
      parentContactNumber: req.body.parentContactNumber || req.body.parentPhone || '',
      studentContactNumber: req.body.studentContactNumber || req.body.phone || '',
      email: req.body.email || req.user!.email,
      address: {
        street: req.body.address?.street || req.body.address || '',
        city: req.body.address?.city || req.body.city || '',
        state: req.body.address?.state || req.body.state || '',
        pincode: req.body.address?.pincode || req.body.pincode || '',
      },
      qualification: req.body.qualification || '',
      courseId: req.body.courseId || undefined,
      // Fees are always derived from the selected course — never taken from the
      // request body, or a student could set their own fee (and therefore their
      // own pendingAmount, which is computed as courseFees - totalPaid).
      courseFees: course?.fees ?? student?.courseFees ?? 0,
      joiningDate: req.body.joiningDate || new Date(),
      paymentMode: req.body.paymentMode || 'emi',
    };

    if (!student) {
      student = await Student.create({
        userId: req.user!._id,
        ...profilePayload,
      });
      notifyAdmins(
        'New Registration 🎓',
        `${student.fullName} submitted a registration awaiting approval.`,
        '/admin/students'
      ).catch((error) => {
        console.error('Failed to create admin notification for new registration:', error);
      });
    } else {
      if (student.isProfileLocked) {
        throw new ForbiddenError(
          'Your profile is locked after approval. Contact admin for changes.'
        );
      }

      student = await Student.findByIdAndUpdate(
        student._id,
        { $set: profilePayload },
        { new: true, runValidators: true }
      );
    }

    sendResponse(res, {
      message: 'Profile updated successfully',
      data: student,
    });
  }
);

// Fields a student may edit on their own record via the generic update route.
// Deliberately excludes admin-only fields (status, isProfileLocked, totalPaid,
// pendingAmount, approvedBy, approvedAt, admissionId, rejectionReason, userId, etc.)
// which must only be changed via the dedicated approve/reject/payment endpoints.
const STUDENT_SELF_EDITABLE_FIELDS = [
  'fullName',
  'dateOfBirth',
  'gender',
  'photoUrl',
  'aadhaarUrl',
  'fatherName',
  'motherName',
  'parentContactNumber',
  'studentContactNumber',
  'email',
  'qualification',
  'courseId',
  'joiningDate',
  'paymentMode',
] as const;
// NOTE: 'courseFees' is intentionally NOT self-editable — it is derived from
// the chosen course below, since pendingAmount = courseFees - totalPaid.

function pickSelfEditableFields(body: Record<string, any>): Record<string, any> {
  const payload: Record<string, any> = {};
  for (const key of STUDENT_SELF_EDITABLE_FIELDS) {
    if (body[key] !== undefined) payload[key] = body[key];
  }
  if (body.address !== undefined) {
    payload.address = {
      street: body.address?.street ?? '',
      city: body.address?.city ?? '',
      state: body.address?.state ?? '',
      pincode: body.address?.pincode ?? '',
    };
  }
  return payload;
}

/**
 * @desc    Update student profile
 * @route   PUT /api/students/:id
 * @access  Admin or Self (before approval)
 */
export const updateStudent = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findById(req.params.id);

    if (!student) {
      throw new NotFoundError('Student not found');
    }

    const isAdminUpdate = req.user!.role === 'admin';

    // Check if student is trying to edit after approval
    if (!isAdminUpdate) {
      if (student.userId.toString() !== req.user!._id.toString()) {
        throw new ForbiddenError('You can only edit your own profile');
      }
      if (student.isProfileLocked) {
        throw new ForbiddenError(
          'Your profile is locked after approval. Contact admin for changes.'
        );
      }
    }

    // Admins may update any field; students are restricted to an allowlist
    // so they can't self-assign approval status, payment totals, etc.
    const updatePayload = isAdminUpdate
      ? req.body
      : pickSelfEditableFields(req.body);

    // When a student switches course, re-derive the fee from the course record
    // rather than trusting any client-supplied amount.
    if (!isAdminUpdate && updatePayload.courseId) {
      const course = await Course.findById(updatePayload.courseId);
      if (!course) throw new BadRequestError('Selected course not found');
      updatePayload.courseFees = course.fees;
    }

    // An admin cutting the fee below what's already been paid would drive
    // pendingAmount negative — that's an overpayment/refund situation, not
    // something to represent silently as a negative balance.
    const isFeeChange =
      isAdminUpdate &&
      updatePayload.courseFees !== undefined &&
      updatePayload.courseFees !== student.courseFees;
    if (isFeeChange && updatePayload.courseFees < student.totalPaid) {
      throw new BadRequestError(
        `New course fees (₹${updatePayload.courseFees}) is less than the amount already paid (₹${student.totalPaid}). Handle the refund separately first.`
      );
    }

    // Update fields
    const updatedStudent = await Student.findByIdAndUpdate(
      req.params.id,
      { $set: updatePayload },
      { new: true, runValidators: true }
    );

    // Installment amounts are a one-time snapshot of pendingAmount at plan
    // creation (see generateInstallmentPlan) — they don't recompute
    // themselves when the fee changes later, so a negotiated discount would
    // otherwise leave the schedule silently pointing at the old total.
    // Rebalance only the still-unpaid installments, in place, preserving
    // due dates and paid history.
    let installmentWarning: string | undefined;
    if (isFeeChange && updatedStudent) {
      const unpaid = await Installment.find({
        studentId: updatedStudent._id,
        status: { $in: ['pending', 'overdue'] },
      }).sort({ installmentNumber: 1 });

      if (unpaid.length > 0) {
        const hasAutopay = unpaid.some((inst) => inst.collectionMethod === 'autopay');
        if (hasAutopay) {
          // Razorpay subscriptions charge a fixed per-cycle amount already
          // committed to on their side — rewriting our local `amount` field
          // would just make our records lie about what actually gets
          // auto-debited. Flag it instead of silently diverging.
          installmentWarning =
            'This student has AutoPay installments — their amounts were NOT adjusted. AutoPay mandate amounts are fixed on Razorpay and must be changed by cancelling and recreating the mandate.';
        } else {
          const amounts = calculateInstallments(updatedStudent.pendingAmount, unpaid.length);
          await Promise.all(
            unpaid.map((inst, i) =>
              Installment.updateOne({ _id: inst._id }, { $set: { amount: amounts[i] } })
            )
          );
        }
      }
    }

    // Notify student if admin made the update
    if (isAdminUpdate && student.userId) {
      await Notification.create({
        recipientId: student.userId,
        title: 'Profile Updated',
        message: 'Your profile has been updated by the admin.',
        type: 'profile_update',
        link: '/dashboard/profile',
      });
    }

    sendResponse(res, {
      message: 'Student updated successfully',
      data: updatedStudent,
      warning: installmentWarning,
    });
  }
);

/**
 * @desc    Approve student registration
 * @route   PATCH /api/students/:id/approve
 * @access  Admin
 */
export const approveStudent = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findById(req.params.id).populate('courseId', 'title');

    if (!student) {
      throw new NotFoundError('Student not found');
    }

    if (student.status === 'approved') {
      throw new BadRequestError('Student is already approved');
    }
    if (student.status === 'cancelled') {
      // Approving would mint a fresh admission ID over the cancelled one.
      throw new BadRequestError('This admission is cancelled — reinstate it instead');
    }

    // Generate admission ID atomically
    const admissionId = await (Counter as any).getNextAdmissionId();

    // Update student
    student.status = 'approved';
    student.admissionId = admissionId;
    student.approvedBy = req.user!._id;
    student.approvedAt = new Date();
    student.isProfileLocked = true;
    await student.save();

    // Create notification
    await Notification.create({
      recipientId: student.userId,
      title: 'Registration Approved! 🎉',
      message: `Congratulations! Your registration has been approved. Your Admission ID is ${admissionId}.`,
      type: 'approval',
      link: '/dashboard',
    });

    const courseName = (student.courseId as any)?.title || 'your course';
    NotificationService.admissionApproved(
      student.email,
      student.studentContactNumber,
      student.fullName,
      admissionId,
      courseName
    ).catch((error) => {
      console.error('Failed to send admission-approved notification:', error);
    });

    sendResponse(res, {
      message: 'Student approved successfully',
      data: {
        student,
        admissionId,
      },
    });
  }
);

/**
 * @desc    Reject student registration
 * @route   PATCH /api/students/:id/reject
 * @access  Admin
 */
export const rejectStudent = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { reason } = req.body;

    if (!reason) {
      throw new BadRequestError('Rejection reason is required');
    }

    const student = await Student.findById(req.params.id);

    if (!student) {
      throw new NotFoundError('Student not found');
    }

    student.status = 'rejected';
    student.rejectionReason = reason;
    await student.save();

    // Create notification
    await Notification.create({
      recipientId: student.userId,
      title: 'Registration Update',
      message: `Your registration was not approved. Reason: ${reason}. Please contact support for assistance.`,
      type: 'rejection',
      link: '/dashboard/profile',
    });

    NotificationService.admissionRejected(
      student.email,
      student.studentContactNumber,
      student.fullName,
      reason
    ).catch((error) => {
      console.error('Failed to send admission-rejected notification:', error);
    });

    sendResponse(res, {
      message: 'Student rejected',
      data: student,
    });
  }
);

/**
 * @desc    Pause a student's account — flags it as paused, records the
 *          reason, and sends the (admin-reviewed/edited) notice email.
 *          The student can still log in; the frontend shows a blocking
 *          popup with the reason and support contact details as soon as
 *          they do (see Student.isPaused / pauseReason).
 * @route   PATCH /api/students/:id/pause
 * @access  Admin
 */
export const pauseStudent = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { category, reason, emailSubject, emailMessage } = req.body;

    const student = await Student.findById(req.params.id);
    if (!student) {
      throw new NotFoundError('Student not found');
    }

    if (student.isPaused) {
      throw new BadRequestError('This student account is already paused');
    }

    student.isPaused = true;
    student.pauseCategory = category;
    student.pauseReason = reason;
    student.pausedAt = new Date();
    student.pausedBy = req.user!._id;
    student.resumedAt = undefined;
    // Resume proof from any previous pause cycle shouldn't carry over and
    // look like it applies to this one.
    student.resumePaymentMethod = undefined;
    student.resumeTransactionId = undefined;
    await student.save();

    await Notification.create({
      recipientId: student.userId,
      title: 'Account Paused',
      message: reason,
      type: 'account_paused',
      link: '/dashboard',
    });

    const emailSent = await NotificationService.accountPaused(
      student.email,
      emailSubject,
      emailMessage
    ).catch((error) => {
      console.error('Failed to send account-paused email:', error);
      return false;
    });

    sendResponse(res, {
      message: 'Student account paused successfully',
      data: { student, emailSent },
    });
  }
);

/**
 * @desc    Resume a paused student's account — clears the paused flag so
 *          the warning popup stops showing.
 *
 *          A fee_payment pause must account for the money before it can be
 *          lifted: by default the amount received is recorded as a real
 *          Payment (through the same helper the manual Record Payment flow
 *          uses, so it can't drift), which updates totalPaid/pendingAmount,
 *          settles installments, generates the receipt and emails it. Pass
 *          recordPayment: false when the payment was already recorded that
 *          way, or is being waived — recording it twice would double-count
 *          the student's totalPaid.
 * @route   PATCH /api/students/:id/resume
 * @access  Admin
 */
export const resumeStudent = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { recordPayment, amount, paymentMethod, transactionId, notes } = req.body;

    const student = await Student.findById(req.params.id).populate('courseId', 'title');
    if (!student) {
      throw new NotFoundError('Student not found');
    }

    if (!student.isPaused) {
      throw new BadRequestError('This student account is not paused');
    }

    const shouldRecordPayment =
      student.pauseCategory === 'fee_payment' && recordPayment !== false;

    let payment: IPayment | undefined;
    let settledInstallments = 0;

    if (shouldRecordPayment) {
      if (!amount || amount <= 0) {
        throw new BadRequestError(
          'Enter the amount received to resume this account, or mark the payment as already recorded'
        );
      }
      if (!paymentMethod || !transactionId) {
        throw new BadRequestError(
          'Record the payment method and transaction/reference ID to resume this account'
        );
      }
      if (!student.courseId) {
        throw new BadRequestError(
          'This student has no course assigned, so a payment cannot be recorded against them. Assign a course first, or mark the payment as already recorded.'
        );
      }
      if (amount > student.pendingAmount) {
        throw new BadRequestError(
          `Amount exceeds the pending balance of ₹${student.pendingAmount.toLocaleString('en-IN')}`
        );
      }

      // Same helper the manual Record Payment flow and the Razorpay webhook
      // use — updates totalPaid/pendingAmount, generates + uploads the
      // receipt PDF, and emails/WhatsApps the payment confirmation.
      payment = await recordPaymentAndNotify({
        student,
        courseId: student.courseId,
        amount,
        paymentMode: student.paymentMode,
        paymentMethod,
        transactionId,
        notes: notes || 'Recorded while resuming a paused account',
        recordedBy: req.user!._id,
      });

      const settledIds = await applyPaymentToInstallments(
        student._id,
        payment._id,
        amount,
        student.pendingAmount <= 0
      );
      settledInstallments = settledIds.length;

      student.resumePaymentMethod = paymentMethod;
      student.resumeTransactionId = transactionId;
      student.resumeAmount = amount;
      student.resumePaymentId = payment._id;
    }

    student.isPaused = false;
    student.resumedAt = new Date();
    await student.save();

    const resumeMessage = payment
      ? `We've received your payment of ₹${amount.toLocaleString('en-IN')} (Ref: ${transactionId}). Your account is active again and your classes resume.`
      : 'Your account is active again and your classes resume.';

    await Notification.create({
      recipientId: student.userId,
      title: 'Account Reactivated',
      message: resumeMessage,
      type: 'account_resumed',
      link: payment ? '/dashboard/payments' : '/dashboard',
    });

    sendResponse(res, {
      message: payment
        ? `Payment of ₹${amount.toLocaleString('en-IN')} recorded and account reactivated${settledInstallments ? ` (${settledInstallments} installment(s) marked paid)` : ''}`
        : 'Student account reactivated successfully',
      data: { student, payment },
    });
  }
);

/**
 * @desc    Turn Do Not Disturb on/off. While on, nothing is emailed or
 *          WhatsApped to the student at all (enforced in the send layer,
 *          see utils/doNotDisturb) until it's turned off again.
 * @route   PATCH /api/students/:id/notifications
 * @access  Admin
 */
export const setStudentNotificationsMuted = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { muted } = req.body;

    const student = await Student.findById(req.params.id);
    if (!student) {
      throw new NotFoundError('Student not found');
    }

    student.notificationsMuted = muted;
    student.notificationsMutedAt = muted ? new Date() : undefined;
    student.notificationsMutedBy = muted ? req.user!._id : undefined;
    await student.save();

    sendResponse(res, {
      message: muted
        ? 'Do Not Disturb is on — no emails or WhatsApp messages will be sent to this student'
        : 'Do Not Disturb is off — notifications to this student have resumed',
      data: student,
    });
  }
);

/**
 * @desc    Cancel a student's admission. Only the status changes — the
 *          profile, documents, payments, installments and the full message
 *          history are all kept. Classes stop; nothing is deleted. Turns on
 *          Do Not Disturb unless an admin-authored notice is being sent.
 * @route   PATCH /api/students/:id/cancel-admission
 * @access  Admin
 */
export const cancelAdmission = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { reason, sendEmail, emailSubject, emailMessage } = req.body;

    const student = await Student.findById(req.params.id);
    if (!student) {
      throw new NotFoundError('Student not found');
    }
    if (student.status === 'cancelled') {
      throw new BadRequestError('This admission is already cancelled');
    }

    // Send the notice (if any) before DND goes on, or the send layer would
    // block it.
    let emailSent: boolean | undefined;
    if (sendEmail) {
      emailSent = await NotificationService.admissionCancelled(
        student.email,
        emailSubject,
        emailMessage
      ).catch((error) => {
        console.error('Failed to send admission-cancelled email:', error);
        return false;
      });
    }

    student.statusBeforeCancellation = student.status as 'pending' | 'approved' | 'rejected';
    student.status = 'cancelled';
    student.cancellationReason = reason;
    student.cancelledAt = new Date();
    student.cancelledBy = req.user!._id;
    if (!student.notificationsMuted) {
      student.notificationsMuted = true;
      student.notificationsMutedAt = new Date();
      student.notificationsMutedBy = req.user!._id;
    }
    await student.save();

    await Notification.create({
      recipientId: student.userId,
      title: 'Admission Cancelled',
      message: 'Your admission has been cancelled and your classes have stopped. Please contact support for details.',
      type: 'admission_cancelled',
      link: '/dashboard',
    });

    // A live AutoPay mandate would keep debiting a cancelled student.
    const liveMandate = await Mandate.exists({
      studentId: student._id,
      status: { $in: ['created', 'authenticated', 'active', 'paused'] },
    });

    sendResponse(res, {
      message: 'Admission cancelled. All records have been kept.',
      data: { student, emailSent },
      warning: liveMandate
        ? 'This student still has an active AutoPay mandate — cancel it from their payments page so they are not charged.'
        : undefined,
    });
  }
);

/**
 * @desc    Reverse a cancellation, restoring the status it had before.
 *          Do Not Disturb is left as-is — turn it off separately.
 * @route   PATCH /api/students/:id/reinstate
 * @access  Admin
 */
export const reinstateAdmission = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findById(req.params.id);
    if (!student) {
      throw new NotFoundError('Student not found');
    }
    if (student.status !== 'cancelled') {
      throw new BadRequestError('This admission is not cancelled');
    }

    student.status = student.statusBeforeCancellation || 'approved';
    student.statusBeforeCancellation = undefined;
    await student.save();

    await Notification.create({
      recipientId: student.userId,
      title: 'Admission Reinstated',
      message: 'Your admission has been reinstated and your classes resume.',
      type: 'admission_reinstated',
      link: '/dashboard',
    });

    sendResponse(res, { message: 'Admission reinstated', data: student });
  }
);

/**
 * @desc    Everything sent to a student: in-app notifications, every logged
 *          email/WhatsApp (including ones blocked by Do Not Disturb), and
 *          installment reminder history.
 * @route   GET /api/students/:id/communications
 * @access  Admin
 */
export const getStudentCommunications = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findById(req.params.id);
    if (!student) {
      throw new NotFoundError('Student not found');
    }

    const user = await User.findById(student.userId).select('email');
    const emails = [...new Set([student.email, user?.email].filter(Boolean) as string[])].map(
      (e) => e.toLowerCase()
    );
    // WhatsApp log rows hold the normalised 91XXXXXXXXXX form.
    const phonePattern = phoneSuffixPattern(student.studentContactNumber);

    const [notifications, messages, reminders] = await Promise.all([
      Notification.find({ recipientId: student.userId }).sort({ createdAt: -1 }).limit(200),
      MessageLog.find({
        $or: [
          { channel: 'email', to: { $in: emails } },
          ...(phonePattern
            ? [
                { channel: 'whatsapp', to: { $regex: phonePattern } },
                // Inbound WhatsApp replies from the student.
                { channel: 'whatsapp', from: { $regex: phonePattern } },
              ]
            : []),
        ],
      })
        .sort({ createdAt: -1 })
        .limit(500),
      Installment.find({ studentId: student._id, reminderSent: true })
        .select('installmentNumber amount dueDate status reminderSentAt collectionMethod')
        .sort({ reminderSentAt: -1 }),
    ]);

    sendResponse(res, {
      message: 'Communications fetched',
      data: { notifications, messages, reminders },
    });
  }
);

/**
 * @desc    Permanently delete a student's admission record, along with
 *          their payments, installments, notifications, and login account.
 * @route   DELETE /api/students/:id
 * @access  Admin
 */
export const deleteStudent = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findById(req.params.id);
    if (!student) {
      throw new NotFoundError('Student not found');
    }

    await Promise.all([
      Payment.deleteMany({ studentId: student._id }),
      Installment.deleteMany({ studentId: student._id }),
      Notification.deleteMany({ recipientId: student.userId }),
      User.deleteOne({ _id: student.userId }),
    ]);

    await student.deleteOne();

    sendResponse(res, { message: 'Student deleted successfully' });
  }
);

/**
 * @desc    Get student dashboard data
 * @route   GET /api/students/me/dashboard
 * @access  Student
 */
export const getMyDashboard = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const student = await Student.findOne({ userId: req.user!._id })
      .populate('courseId');

    if (!student) {
      sendResponse(res, {
        message: 'Student profile not found',
        data: {
          student: null,
          unreadNotifications: 0,
        },
      });
      return;
    }

    // Get unread notifications count
    const unreadNotifications = await Notification.countDocuments({
      recipientId: req.user!._id,
      isRead: false,
    });

    sendResponse(res, {
      message: 'Dashboard data fetched',
      data: {
        student,
        unreadNotifications,
      },
    });
  }
);
