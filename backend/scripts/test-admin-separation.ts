/**
 * Proves one admin can't reach another admin's data. Creates two throwaway admins with a full
 * set of records, has each try to read/change the other's through the real API, then cleans up.
 *
 *   npm run test:separation
 *
 * Refuses to run against anything but a database on this computer.
 */
import 'dotenv/config';
import http from 'http';
import type { AddressInfo } from 'net';
import { Role } from '@prisma/client';

process.env.NODE_ENV = 'script';
// Never touch real file storage or send real email, whatever backend/.env says.
process.env.S3_ENDPOINT = 'http://localhost:9';
process.env.S3_BUCKET_NAME = 'test';
delete process.env.RESEND_API_KEY;
delete process.env.SENDGRID_API_KEY;
if (!['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL ?? '').hostname)) {
  console.error('Refusing to run: DATABASE_URL is not a local database.');
  process.exit(1);
}
/* eslint-disable @typescript-eslint/no-require-imports */
const prisma = (require('../src/lib/prisma') as typeof import('../src/lib/prisma')).default;
const app = (require('../src/app') as typeof import('../src/app')).default;
const { signAccessToken } = require('../src/lib/jwt') as typeof import('../src/lib/jwt');
const { getOverdueOrNearingPatients } = require('../src/services/touchBase.service') as typeof import('../src/services/touchBase.service');
const { getStaffRecipients } = require('../src/services/ownership.service') as typeof import('../src/services/ownership.service');

const TAG_PREFIX = 'sep-test-';
const TAG = `${TAG_PREFIX}${Date.now()}`;
let base = '';
let passed = 0;
const failures: string[] = [];

function check(name: string, ok: boolean, detail: unknown = ''): void {
  if (ok) passed += 1;
  else failures.push(`${name} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
}

async function call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const json: any = await res.json().catch(() => ({}));
  return { status: res.status, data: json.data };
}

async function must(token: string, method: string, path: string, body?: unknown): Promise<any> {
  const r = await call(token, method, path, body);
  check(`own ${method} ${path}`, r.status < 300, r.status);
  return r.data;
}

interface World { id: number; token: string; patientToken: string; [key: string]: any }

async function buildWorld(name: string): Promise<World> {
  const admin = await prisma.user.create({
    data: { email: `${TAG}-${name}@example.com`, passwordHash: 'x', role: Role.ADMIN, firstName: name, lastName: 'Admin' },
  });
  const token = signAccessToken({ sub: admin.id, role: admin.role });
  const user = await must(token, 'POST', '/auth/register', { firstName: `${name}Client`, phone: '1', role: 'PATIENT' });
  const p = user.patientProfile.id;
  const med = await must(token, 'POST', '/medications', { name: `${TAG}-${name}` });
  const asg = await must(token, 'POST', `/patients/${p}/assignments`, { medicationId: med.id, startDate: '2026-01-01' });
  const day = '2026-01-02';
  const order = await must(token, 'POST', `/patients/${p}/assignments/${asg.id}/orders`, { date: day, dose: '1mg' });
  const log = await must(token, 'POST', `/patients/${p}/health-logs`, { date: day, weight: 70 });
  const metric = await must(token, 'POST', `/patients/${p}/health-metrics`, { type: 'BP', value: 1, recordedAt: day });
  const note = await must(token, 'POST', `/patients/${p}/notes`, { body: 'private' });
  const appt = await must(token, 'POST', `/patients/${p}/appointments`, { scheduledFor: '2027-01-01T10:00:00Z' });
  const test = await must(token, 'POST', `/patients/${p}/test-requests`, { name: 'Blood', dueDate: day });
  const photo = await must(token, 'POST', `/patients/${p}/photos`, { url: 'http://x/y.jpg', key: `patients/${p}/y.jpg` });
  const doc = await must(token, 'POST', `/patients/${p}/documents`, { url: 'http://x/y.pdf', fileType: 'application/pdf' });
  const msg = await must(token, 'POST', `/patients/${p}/messages`, { body: 'hi' });
  await must(token, 'PATCH', `/patients/${p}`, { touchBaseThresholdDays: 1 });
  const provider = await prisma.provider.findUniqueOrThrow({ where: { userId: admin.id } });
  return {
    id: admin.id, token, patientToken: signAccessToken({ sub: user.id, role: Role.PATIENT }),
    userId: user.id, p, med: med.id, asg: asg.id, order: order.id, log: log.id, metric: metric.id, note: note.id,
    appt: appt.id, test: test.id, photo: photo.id, doc: doc.id, msg: msg.id, provider: provider.id,
  };
}

/** Everything `me` could try against `other`. Each must be refused. */
async function attack(label: string, me: World, other: World): Promise<void> {
  const o = other;
  const viaOther = `/patients/${o.p}`;
  const viaMine = `/patients/${me.p}`; // my own patient in the path, the other admin's record id after it
  const attempts: [string, string, unknown?][] = [
    ...['', '/assignments', '/assignments/today', '/health-logs', '/health-logs/trend', '/health-metrics', '/health-metrics/types',
      '/health-metrics/trend?type=BP', '/notes', '/appointments', '/test-requests', '/photos', '/documents', '/messages', '/timeline',
      '/summary', '/credentials', '/upload-history', `/assignments/${o.asg}/orders`, `/assignments/${o.asg}/prescription.pdf`,
      `/health-logs/${o.log}`].map((s): [string, string] => ['GET', viaOther + s]),
    ['PATCH', viaOther, { firstName: 'Hacked' }],
    ['POST', `${viaOther}/contact`, {}],
    ['POST', `${viaOther}/notes`, { body: 'x' }],
    ['POST', `${viaOther}/messages`, { body: 'x' }],
    ['POST', `${viaOther}/health-logs`, { date: '2026-01-03' }],
    ['POST', `${viaOther}/health-metrics`, { type: 'BP', value: 2, recordedAt: '2026-01-03' }],
    ['POST', `${viaOther}/appointments`, { scheduledFor: '2027-01-01T10:00:00Z' }],
    ['POST', `${viaOther}/test-requests`, { name: 'x', dueDate: '2026-01-03' }],
    ['POST', `${viaOther}/assignments`, { medicationId: me.med, startDate: '2026-01-01' }],
    ['POST', `${viaOther}/photos/presign`, { filename: 'a.jpg', contentType: 'image/jpeg' }],
    ['POST', `${viaOther}/documents/presign`, { filename: 'a.pdf', contentType: 'application/pdf' }],
    // Right patient, wrong record
    ['PATCH', `${viaMine}/assignments/${o.asg}`, { frequency: 'Hacked' }],
    ['DELETE', `${viaMine}/assignments/${o.asg}`],
    ['POST', `${viaMine}/assignments/${o.asg}/refill`],
    ['GET', `${viaMine}/assignments/${o.asg}/orders`],
    ['POST', `${viaMine}/assignments/${o.asg}/orders`, { date: '2026-01-03', dose: 'x' }],
    ['DELETE', `${viaMine}/assignments/${me.asg}/orders/${o.order}`],
    ['GET', `${viaMine}/assignments/${o.asg}/prescription.pdf`],
    ['GET', `${viaMine}/health-logs/${o.log}`],
    ['PATCH', `${viaMine}/health-logs/${o.log}`, { weight: 1 }],
    ['DELETE', `${viaMine}/health-logs/${o.log}`],
    ['DELETE', `${viaMine}/health-metrics/${o.metric}`],
    ['PATCH', `${viaMine}/notes/${o.note}`, { body: 'x' }],
    ['DELETE', `${viaMine}/notes/${o.note}`],
    ['PATCH', `${viaMine}/appointments/${o.appt}`, { status: 'CANCELLED' }],
    ['PATCH', `${viaMine}/test-requests/${o.test}`, { status: 'CANCELLED' }],
    ['PATCH', `${viaMine}/messages/${o.msg}/read`],
    // Linking the other admin's things to my own patient
    ['POST', `${viaMine}/assignments`, { medicationId: o.med, startDate: '2026-01-01' }],
    ['PATCH', viaMine, { providerId: o.provider }],
    ['POST', `${viaMine}/appointments`, { scheduledFor: '2027-01-01T10:00:00Z', providerId: o.provider }],
    ['PATCH', `${viaMine}/appointments/${me.appt}`, { providerId: o.provider }],
    ['POST', `${viaMine}/photos`, { url: 'http://x', key: `patients/${o.p}/y.jpg` }],
    ['POST', `${viaMine}/photos`, { url: 'http://x', healthLogId: o.log }],
    ['PATCH', `/photos/${me.photo}`, { key: `patients/${o.p}/y.jpg` }],
    ['POST', `${viaMine}/documents`, { url: 'http://x', fileType: 'a', key: `patients/${o.p}/y.pdf` }],
    ['POST', `${viaMine}/health-metrics`, { type: 'BP', value: 2, recordedAt: '2026-01-03', documentId: o.doc }],
    ['PATCH', `${viaMine}/test-requests/${me.test}`, { documentId: o.doc }],
    // Direct ids
    ['GET', `/assignments/${o.asg}/logs`],
    ['POST', `/assignments/${o.asg}/logs`, { status: 'TAKEN' }],
    ['GET', `/reminders/${o.p}`],
    ...(['photos', 'documents'] as const).flatMap((k): [string, string, unknown?][] => {
      const id = k === 'photos' ? o.photo : o.doc;
      return [['GET', `/${k}/${id}`], ['PATCH', `/${k}/${id}`, { caption: 'x', tag: 'x' }], ['DELETE', `/${k}/${id}`]];
    }),
    ['GET', `/medications/${o.med}`],
    ['PATCH', `/medications/${o.med}`, { name: 'Hacked' }],
    ['DELETE', `/medications/${o.med}`],
    ['PATCH', `/providers/${o.provider}`, { npi: 'x' }],
    ['DELETE', `/users/${o.userId}`],
    ['DELETE', `/users/${o.id}`],
    ['POST', `/users/${o.userId}/reset-password`, { newPassword: 'Hacked12345' }],
    ['POST', `/users/${o.id}/reset-password`, { newPassword: 'Hacked12345' }],
    ['POST', '/auth/register', { role: 'ADMIN', email: `${TAG}-new@example.com`, password: 'Abcdef12345', firstName: 'x', lastName: 'y' }],
  ];
  for (const [method, path, body] of attempts) {
    const r = await call(me.token, method, path, body);
    check(`${label}: ${method} ${path} ${JSON.stringify(body ?? '')}`, [400, 403, 404].includes(r.status), `was allowed (${r.status})`);
  }
}

/** Every "show me all of them" screen contains mine and none of theirs. */
async function lists(label: string, me: World, other: World): Promise<void> {
  const cases: [string, (r: any) => unknown, unknown, unknown][] = [
    ['/patients', (r) => r.id, me.p, other.p],
    [`/patients?providerId=${me.provider}`, (r) => r.id, me.p, other.p],
    ['/medications', (r) => r.id, me.med, other.med],
    [`/medications?search=${TAG}`, (r) => r.id, me.med, other.med],
    ['/appointments', (r) => r.id, me.appt, other.appt],
    ['/test-requests', (r) => r.id, me.test, other.test],
    ['/test-requests?overdue=true', (r) => r.id, me.test, other.test],
    ['/touch-base/queue', (r) => r.id, me.p, other.p],
    ['/providers', (r) => r.id, me.provider, other.provider],
    ['/users', (r) => r.id, me.userId, other.userId],
    ['/users', (r) => r.id, me.id, other.id],
    ['/notifications', (r) => r.patientId, me.p, other.p],
  ];
  for (const [path, pick, mine, theirs] of cases) {
    const r = await call(me.token, 'GET', path);
    const ids = (r.data ?? []).map(pick);
    check(`${label}: GET ${path} shows own`, ids.includes(mine), ids);
    check(`${label}: GET ${path} hides other's`, !ids.includes(theirs), ids);
  }
  const foreign = await call(me.token, 'GET', `/patients?providerId=${other.provider}`);
  check(`${label}: filtering by the other's provider shows nothing of theirs`, !(foreign.data ?? []).some((x: any) => x.id === other.p));
}

/** Also sweeps up leftovers from any earlier run that was interrupted. */
async function cleanup(): Promise<void> {
  const admins = await prisma.user.findMany({ where: { role: Role.ADMIN, email: { startsWith: TAG_PREFIX } }, select: { id: true } });
  const ids = admins.map((a) => a.id);
  const patients = await prisma.patientProfile.findMany({ where: { user: { ownerId: { in: ids } } }, select: { id: true } });
  const inPatients = { patientId: { in: patients.map((p) => p.id) } };
  const accounts = await prisma.user.findMany({ where: { OR: [{ id: { in: ids } }, { ownerId: { in: ids } }] }, select: { id: true } });
  const userIds = accounts.map((u) => u.id);
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.healthMetric.deleteMany({ where: inPatients });
  await prisma.testRequest.deleteMany({ where: inPatients });
  await prisma.document.deleteMany({ where: inPatients });
  await prisma.photo.deleteMany({ where: inPatients });
  await prisma.medicationLog.deleteMany({ where: { OR: [{ assignment: inPatients }, { userId: { in: userIds } }] } });
  await prisma.medicationAssignment.deleteMany({ where: inPatients });
  await prisma.patientProfile.deleteMany({ where: { user: { ownerId: { in: ids } } } });
  await prisma.user.deleteMany({ where: { ownerId: { in: ids } } });
  await prisma.medication.deleteMany({ where: { ownerId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

(async () => {
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    const [a, b] = [await buildWorld('A'), await buildWorld('B')];

    // A client's message alerts only their own admin
    for (const w of [a, b]) await must(w.patientToken, 'POST', `/patients/${w.p}/messages`, { body: 'question' });
    await new Promise((r) => setTimeout(r, 300)); // alerts are written in the background

    await lists('A', a, b);
    await lists('B', b, a);

    // Settings are per admin
    await must(a.token, 'PATCH', '/touch-base/settings', { defaultThresholdDays: 11 });
    await must(b.token, 'PATCH', '/touch-base/settings', { defaultThresholdDays: 22 });
    check('settings stay separate', (await must(a.token, 'GET', '/touch-base/settings')).defaultThresholdDays === 11);

    // What the reminder job uses
    const queue = await getOverdueOrNearingPatients({ ownerId: a.id });
    check('reminders cover own patient only', queue.some((q) => q.id === a.p) && !queue.some((q) => q.id === b.p));
    const recipients = (await getStaffRecipients(a.id)).map((u) => u.id);
    check('reminders go to own admin only', recipients.includes(a.id) && !recipients.includes(b.id));

    const before = JSON.stringify(await snapshot(b));
    await attack('A→B', a, b);
    check("B's data is unchanged after A's attempts", JSON.stringify(await snapshot(b)) === before);
    await attack('B→A', b, a);

    // Staff only ever reach their own admin's side
    const staff = await must(a.token, 'POST', '/auth/register', {
      role: 'STAFF', email: `${TAG}-staff@example.com`, password: 'Abcdef12345', firstName: 'S', lastName: 'T',
    });
    const staffToken = signAccessToken({ sub: staff.id, role: Role.STAFF });
    check("staff can't open other admin's patient", (await call(staffToken, 'GET', `/patients/${b.p}`)).status === 404);
    const staffMeds = ((await call(staffToken, 'GET', '/medications')).data ?? []).map((m: any) => m.id);
    check('staff see own catalog only', staffMeds.includes(a.med) && !staffMeds.includes(b.med));

    // Clients still reach only themselves
    check('client opens own record', (await call(a.patientToken, 'GET', `/patients/${a.p}`)).status === 200);
    check("client can't open another's", (await call(a.patientToken, 'GET', `/patients/${b.p}`)).status === 403);

    // Normal work still goes through afterwards
    await must(a.token, 'PATCH', `/patients/${a.p}`, { firstName: 'Renamed', providerId: a.provider });
    await must(a.token, 'PATCH', `/patients/${a.p}/assignments/${a.asg}`, { frequency: 'Weekly' });
    await must(a.token, 'PATCH', `/medications/${a.med}`, { name: `${TAG}-renamed` });
    await must(a.token, 'POST', `/users/${a.userId}/reset-password`, { newPassword: 'Abcdef12345' });
    await must(a.token, 'GET', `/patients/${a.p}/credentials`);
    await must(a.token, 'DELETE', `/patients/${a.p}/assignments/${a.asg}/orders/${a.order}`);
  } finally {
    await cleanup();
    server.close();
    await prisma.$disconnect();
  }
  for (const f of failures) console.error(`FAIL  ${f}`);
  console.log(`${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

async function snapshot(w: World): Promise<unknown> {
  const patientId = w.p;
  return Promise.all([
    prisma.user.findMany({ where: { OR: [{ id: w.id }, { ownerId: w.id }] }, orderBy: { id: 'asc' } }),
    prisma.patientProfile.findUnique({
      where: { id: patientId },
      include: {
        medicationAssignments: { include: { logs: true, orders: true } }, healthLogs: true, photos: true, appointments: true,
        messages: true, documents: true, testRequests: true, healthMetrics: true, notes: true,
      },
    }),
    prisma.medication.findMany({ where: { ownerId: w.id } }),
    prisma.provider.findMany({ where: { userId: w.id } }),
  ]);
}
