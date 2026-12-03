import request from 'supertest';
import app from '../src/app';
import Course from '../src/models/Course';
import { cleanCourse } from '../src/scripts/cleanPublicCourseContent';
import { connectTestDB, clearTestDB, disconnectTestDB } from './setup/db';

beforeAll(connectTestDB);
afterAll(disconnectTestDB);
afterEach(clearTestDB);

describe('course fees are not public', () => {
  beforeEach(() =>
    Course.create({ title: 'SQL', slug: 'sql', shortDescription: 's', fullDescription: 'f', thumbnailUrl: 't', duration: '6 Weeks', fees: 8000 })
  );

  it('logged-out visitors (and a forged cookie) never get fees', async () => {
    for (const cookie of ['', 'token=forged']) {
      const list = await request(app).get('/api/courses').set('Cookie', cookie);
      const one = await request(app).get('/api/courses/sql').set('Cookie', cookie);
      expect(list.body.data[0]).toMatchObject({ slug: 'sql', duration: '6 Weeks' });
      expect(one.body.data.slug).toBe('sql');
      expect(list.text + one.text).not.toMatch(/fees|8000/);
    }
  });

  it('a logged-in student still gets them, for the profile form', async () => {
    const student = request.agent(app);
    await student.post('/api/auth/register').send({ email: 's@example.com', password: 'Password123' });
    expect((await student.get('/api/courses')).body.data[0].fees).toBe(8000);
    expect((await student.get('/api/courses/sql')).body.data.fees).toBe(8000);
  });
});

describe('cleanCourse', () => {
  const base = { slug: 'python-programming', title: 'Python', mode: 'offline', duration: '2–3 Months', shortDescription: 'Flask & Django', technologies: ['Python 3', 'Flask'], curriculum: [{ moduleTitle: 'OOP', topics: ['Classes'] }, { moduleTitle: 'Web: Flask & Django', topics: [] }],
    faqs: [
      { question: 'What is the fee for the Python course?', answer: 'The Python course fee is ₹15,000.' },
      { question: 'Can I pay in installments?', answer: 'Yes, EMI.' },
      { question: 'Is placement support guaranteed?', answer: 'Yes, we provide 100% placement assistance' },
      { question: 'Do I need prior coding experience?', answer: 'No.' },
    ] } as any;

  it('removes fees, instalments, promises and full-stack-only topics, and is stable on a second run', () => {
    const out = cleanCourse(base);
    expect(JSON.stringify(out)).not.toMatch(/₹|EMI|fee\b|install|placement|100% (?!job assistance)/i);
    expect(JSON.stringify([out.curriculum, out.technologies, out.faqs])).not.toMatch(/Flask|Django/i);
    expect(out.faqs.map((f) => f.question)).toEqual(['Do I need prior coding experience?', 'Do you provide job assistance?']);
    expect(out.mode).toBe('hybrid');
    expect(cleanCourse({ ...base, ...out })).toEqual(out);
  });
});
