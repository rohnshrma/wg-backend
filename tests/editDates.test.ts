import request from 'supertest';
import axios from 'axios';
import app from '../src/app';
import User from '../src/models/User';
import Student from '../src/models/Student';
import Course from '../src/models/Course';
import Installment from '../src/models/Installment';
import transporter from '../src/config/email';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

beforeAll(async () => {
  await connectTestDB();
});

beforeEach(() => {
  jest.spyOn(transporter, 'sendMail').mockResolvedValue({} as any);
  jest.spyOn(axios, 'post').mockResolvedValue({ data: {} });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await clearTestDB();
});

afterAll(async () => {
  await disconnectTestDB();
});

const DAY = 86400000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const setup = async () => {
  await User.create({ email: 'dates-admin@example.com', password: 'Password123', role: 'admin' });
  const studentUser = await User.create({ email: 'dates-student@example.com', password: 'Password123', role: 'student' });
  const course = await Course.create({
    title: 'MERN Stack',
    shortDescription: 'MERN',
    fullDescription: 'MERN in depth',
    thumbnailUrl: 'https://example.com/thumb.jpg',
    duration: '6 months',
    fees: 30000,
  });
  const student = await Student.create({
    userId: studentUser._id,
    status: 'approved',
    admissionId: 'WEBI-TEST-DATES',
    fullName: 'Dates Test',
    dateOfBirth: new Date('2000-01-01'),
    gender: 'female',
    fatherName: 'Father',
    motherName: 'Mother',
    parentContactNumber: '9999999999',
    studentContactNumber: '8888888888',
    email: 'dates-student@example.com',
    address: { street: '1 Main St', city: 'City', state: 'State', pincode: '123456' },
    qualification: 'B.Tech',
    courseId: course._id,
    courseFees: 30000,
    joiningDate: new Date('2026-01-01'),
    paymentMode: 'emi',
  });
  const installment = await Installment.create({
    studentId: student._id,
    installmentNumber: 1,
    amount: 10000,
    dueDate: new Date(Date.now() + 10 * DAY),
    reminderSent: true,
    reminderSentAt: new Date(),
  });
  const admin = request.agent(app);
  await admin.post('/api/auth/login').send({ email: 'dates-admin@example.com', password: 'Password123' });
  const studentAgent = request.agent(app);
  await studentAgent.post('/api/auth/login').send({ email: 'dates-student@example.com', password: 'Password123' });
  return { admin, studentAgent, student, installment };
};

describe('Admin changes an installment due date', () => {
  it('moves the date, keeps it pending and resets the reminder flag', async () => {
    const { admin, installment } = await setup();
    const newDate = isoDay(new Date(Date.now() + 40 * DAY));

    const res = await admin.patch(`/api/payments/installments/${installment._id}/due-date`).send({ dueDate: newDate });

    expect(res.status).toBe(200);
    const saved = await Installment.findById(installment._id);
    expect(isoDay(saved!.dueDate)).toBe(newDate);
    expect(saved!.status).toBe('pending');
    expect(saved!.reminderSent).toBe(false);
    expect(saved!.reminderSentAt).toBeUndefined();
  });

  it('marks it overdue when moved into the past, and pending again when moved forward', async () => {
    const { admin, installment } = await setup();
    const url = `/api/payments/installments/${installment._id}/due-date`;

    await admin.patch(url).send({ dueDate: isoDay(new Date(Date.now() - 5 * DAY)) }).expect(200);
    expect((await Installment.findById(installment._id))!.status).toBe('overdue');

    await admin.patch(url).send({ dueDate: isoDay(new Date(Date.now() + 5 * DAY)) }).expect(200);
    expect((await Installment.findById(installment._id))!.status).toBe('pending');
  });

  it('refuses a paid installment', async () => {
    const { admin, installment } = await setup();
    await Installment.updateOne({ _id: installment._id }, { status: 'paid', paidDate: new Date() });

    const res = await admin.patch(`/api/payments/installments/${installment._id}/due-date`).send({ dueDate: '2027-03-01' });

    expect(res.status).toBe(400);
  });

  it('rejects a missing or invalid date', async () => {
    const { admin, installment } = await setup();
    const url = `/api/payments/installments/${installment._id}/due-date`;
    expect((await admin.patch(url).send({})).status).toBe(422);
    expect((await admin.patch(url).send({ dueDate: 'next week' })).status).toBe(422);
  });

  it('is admin-only', async () => {
    const { studentAgent, installment } = await setup();
    const res = await studentAgent.patch(`/api/payments/installments/${installment._id}/due-date`).send({ dueDate: '2027-03-01' });
    expect(res.status).toBe(403);
    expect(isoDay((await Installment.findById(installment._id))!.dueDate)).not.toBe('2027-03-01');
  });
});

describe('Admin changes a joining date', () => {
  it('saves the new joining date', async () => {
    const { admin, student } = await setup();
    const res = await admin.put(`/api/students/${student._id}`).send({ joiningDate: '2026-02-15' });
    expect(res.status).toBe(200);
    expect(isoDay((await Student.findById(student._id))!.joiningDate)).toBe('2026-02-15');
  });

  it("doesn't let an approved student change their own joining date", async () => {
    const { studentAgent, student } = await setup();
    // Approval locks the profile (see approveStudent); before that the student fills it in on the admission form.
    await Student.updateOne({ _id: student._id }, { isProfileLocked: true });
    const res = await studentAgent.put(`/api/students/${student._id}`).send({ joiningDate: '2025-06-01' });
    expect(res.status).toBe(403);
    expect(isoDay((await Student.findById(student._id))!.joiningDate)).toBe('2026-01-01');
  });
});
