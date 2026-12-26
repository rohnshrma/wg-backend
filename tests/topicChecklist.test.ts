import request from 'supertest';
import app from '../src/app';
import User from '../src/models/User';
import Student from '../src/models/Student';
import Course from '../src/models/Course';
import { buildChecklist, topicKey } from '../src/services/topicChecklist';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

beforeAll(connectTestDB);
afterEach(clearTestDB);
afterAll(disconnectTestDB);

const curriculum = [
  { moduleTitle: 'Excel', topics: ['Formulas', 'Pivot tables', 'VLOOKUP & XLOOKUP'] },
  { moduleTitle: 'SQL', topics: ['SELECT basics', 'Joins'] },
];

async function setup(status: 'approved' | 'pending' = 'approved') {
  const course = await Course.create({
    title: 'Data Analytics',
    shortDescription: 'Data analytics',
    fullDescription: 'Data analytics in depth',
    thumbnailUrl: 'https://example.com/thumb.jpg',
    duration: '6 months',
    fees: 21000,
    curriculum,
  });
  const user = await User.create({ email: 'learner@example.com', password: 'Password123', role: 'student' });
  const student = await Student.create({
    userId: user._id,
    status,
    fullName: 'Test Learner',
    dateOfBirth: new Date('2000-01-01'),
    gender: 'female',
    fatherName: 'Father',
    motherName: 'Mother',
    parentContactNumber: '9999999999',
    studentContactNumber: '8888888888',
    email: 'learner@example.com',
    address: { street: '1 Main St', city: 'Gurugram', state: 'Haryana', pincode: '122001' },
    qualification: 'B.Com',
    courseId: course._id,
    courseFees: 21000,
    joiningDate: new Date('2026-01-01'),
    paymentMode: 'full',
  });
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email: 'learner@example.com', password: 'Password123' });
  return { agent, course, student };
}

describe('buildChecklist', () => {
  it('turns modules into topics with subtopics and counts what is done', () => {
    const list = buildChecklist(curriculum as any, [topicKey('Excel', 'Formulas'), 'stale::key']);
    expect(list.total).toBe(5);
    expect(list.completed).toBe(1);
    expect(list.modules[0]).toMatchObject({ title: 'Excel', completed: 1, total: 3 });
    expect(list.modules[0].topics[0]).toMatchObject({ title: 'Formulas', done: true });
  });

  it('matches keys regardless of case and extra spaces', () => {
    expect(topicKey(' Excel ', 'Pivot   tables')).toBe(topicKey('excel', 'pivot tables'));
  });
});

async function adminAgent() {
  await User.create({ email: 'admin@example.com', password: 'Password123', role: 'admin' });
  const admin = request.agent(app);
  await admin.post('/api/auth/login').send({ email: 'admin@example.com', password: 'Password123' });
  return admin;
}

describe('topic checklist API: the admin marks, the student sees', () => {
  it('shows an approved student their course topics, all unticked at first', async () => {
    const { agent } = await setup();
    const res = await agent.get('/api/students/me/checklist');
    expect(res.status).toBe(200);
    expect(res.body.data.courseTitle).toBe('Data Analytics');
    expect(res.body.data.total).toBe(5);
    expect(res.body.data.completed).toBe(0);
    expect(res.body.data.modules.map((m: any) => m.title)).toEqual(['Excel', 'SQL']);
  });

  it("lets the admin tick and untick a student's subtopic, and the student sees it", async () => {
    const { agent, student } = await setup();
    const admin = await adminAgent();
    const key = topicKey('SQL', 'Joins');

    const tick = await admin.patch(`/api/students/${student._id}/checklist`).send({ key, done: true });
    expect(tick.status).toBe(200);
    expect(tick.body.data.completed).toBe(1);
    // Ticking twice does not double count.
    await admin.patch(`/api/students/${student._id}/checklist`).send({ key, done: true });
    expect((await Student.findById(student._id))?.completedTopics).toEqual([key]);

    const seen = await agent.get('/api/students/me/checklist');
    expect(seen.body.data.completed).toBe(1);

    const untick = await admin.patch(`/api/students/${student._id}/checklist`).send({ key, done: false });
    expect(untick.body.data.completed).toBe(0);
    expect((await Student.findById(student._id))?.completedTopics).toEqual([]);
  });

  it('does not let a student tick anything, for themselves or anyone else', async () => {
    const { agent, student } = await setup();
    const key = topicKey('SQL', 'Joins');
    expect((await agent.patch('/api/students/me/checklist').send({ key, done: true })).status).toBeGreaterThanOrEqual(400);
    expect((await agent.patch(`/api/students/${student._id}/checklist`).send({ key, done: true })).status).toBe(403);
    expect((await agent.get(`/api/students/${student._id}/checklist`)).status).toBe(403);
    expect((await Student.findById(student._id))?.completedTopics).toEqual([]);
  });

  it('keeps ticks when the admin re-saves or reorders the curriculum', async () => {
    const { agent, course, student } = await setup();
    const admin = await adminAgent();
    await admin.patch(`/api/students/${student._id}/checklist`).send({ key: topicKey('Excel', 'Pivot tables'), done: true });

    await Course.findByIdAndUpdate(course._id, {
      $set: { curriculum: [{ moduleTitle: 'SQL', topics: ['Joins'] }, { moduleTitle: 'Excel', topics: ['Pivot tables', 'Charts'] }] },
    });

    const res = await agent.get('/api/students/me/checklist');
    const excel = res.body.data.modules.find((m: any) => m.title === 'Excel');
    expect(excel.topics.find((t: any) => t.title === 'Pivot tables').done).toBe(true);
    expect(res.body.data.completed).toBe(1);
  });

  it('refuses a subtopic that is not in the curriculum, and a malformed request', async () => {
    const { student } = await setup();
    const admin = await adminAgent();
    expect((await admin.patch(`/api/students/${student._id}/checklist`).send({ key: 'excel::macros', done: true })).status).toBe(400);
    expect((await admin.patch(`/api/students/${student._id}/checklist`).send({ key: topicKey('SQL', 'Joins'), done: 'yes' })).status).toBe(422);
  });

  it('is closed to the student until the admission is approved', async () => {
    const { agent } = await setup('pending');
    expect((await agent.get('/api/students/me/checklist')).status).toBe(403);
  });
});
