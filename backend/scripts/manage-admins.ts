/**
 * Developer-only tool for admin accounts (there is no way to create an admin from the app).
 *
 *   npm run admin -- list
 *   npm run admin -- create --email a@b.com --first Jane --last Doe
 *   npm run admin -- claim-unowned --email a@b.com
 *
 * Uses DATABASE_URL from backend/.env. Changing anything that isn't on this computer also
 * needs --live, so the real database can't be changed by accident.
 */
import 'dotenv/config';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';

process.env.NODE_ENV = 'script'; // keeps Prisma's query log out of the output
// eslint-disable-next-line @typescript-eslint/no-require-imports
const prisma = (require('../src/lib/prisma') as typeof import('../src/lib/prisma')).default;

const [command, ...rest] = process.argv.slice(2);

function option(name: string): string | undefined {
  const i = rest.indexOf(`--${name}`);
  const value = i === -1 ? undefined : rest[i + 1];
  return value && !value.startsWith('--') ? value.trim() : undefined;
}

function required(name: string): string {
  const value = option(name);
  if (!value) throw new Error(`Missing --${name}`);
  return value;
}

function checkTarget(): void {
  const { hostname, pathname } = new URL(process.env.DATABASE_URL ?? '');
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  console.log(`Database: ${hostname}${pathname} ${isLocal ? '(this computer)' : '(NOT this computer)'}\n`);
  if (!isLocal && command !== 'list' && !rest.includes('--live')) {
    throw new Error('This is not a local database. Add --live if you really mean to change it.');
  }
}

async function list(): Promise<void> {
  const admins = await prisma.user.findMany({
    where: { role: Role.ADMIN },
    orderBy: { id: 'asc' },
    select: {
      id: true, email: true, firstName: true, lastName: true,
      _count: { select: { ownedAccounts: { where: { role: Role.PATIENT } }, ownedMedications: true } },
    },
  });
  console.table(admins.map((a) => ({
    id: a.id, email: a.email, name: `${a.firstName} ${a.lastName}`,
    patients: a._count.ownedAccounts, catalogItems: a._count.ownedMedications,
  })));
  const [accounts, items] = await Promise.all([
    prisma.user.count({ where: { ownerId: null, role: { not: Role.ADMIN } } }),
    prisma.medication.count({ where: { ownerId: null } }),
  ]);
  console.log(`Not assigned to any admin (hidden from everyone): ${accounts} account(s), ${items} catalog item(s)`);
}

async function create(): Promise<void> {
  const email = required('email');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('--email is not a valid email address');
  const taken = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  if (taken) throw new Error('That email is already used by another account');

  const password = crypto.randomBytes(12).toString('base64url');
  await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(password, 12),
      role: Role.ADMIN,
      firstName: required('first'),
      lastName: required('last'),
    },
  });
  console.log('Admin created. They start with no patients and an empty catalog.');
  console.log(`  Email:    ${email}`);
  console.log(`  Password: ${password}`);
  console.log('This password is shown only once. Ask them to change it from their profile.');
}

async function claimUnowned(): Promise<void> {
  const admin = await prisma.user.findUnique({ where: { email: required('email') } });
  if (!admin || admin.role !== Role.ADMIN) throw new Error('No admin with that email');

  const [accounts, items] = await prisma.$transaction(async (tx) => {
    const a = await tx.user.updateMany({ where: { ownerId: null, role: { not: Role.ADMIN } }, data: { ownerId: admin.id } });
    const m = await tx.medication.updateMany({ where: { ownerId: null }, data: { ownerId: admin.id } });
    // Settings saved before data was separated; skipped if this admin already has their own.
    const own = await tx.touchBaseSettings.findUnique({ where: { ownerId: admin.id } });
    const old = await tx.touchBaseSettings.findFirst({ where: { ownerId: null }, orderBy: { id: 'asc' } });
    if (!own && old) await tx.touchBaseSettings.update({ where: { id: old.id }, data: { ownerId: admin.id } });
    return [a.count, m.count];
  });
  console.log(`Assigned ${accounts} account(s) and ${items} catalog item(s) to ${admin.email}`);
}

const commands: Record<string, () => Promise<void>> = { list, create, 'claim-unowned': claimUnowned };

(async () => {
  const run = commands[command];
  if (!run) throw new Error(`Usage: npm run admin -- <${Object.keys(commands).join(' | ')}>`);
  checkTarget();
  await run();
})()
  .catch((e) => {
    console.error(`Error: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
