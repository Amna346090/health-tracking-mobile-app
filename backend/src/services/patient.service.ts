import prisma from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { Gender } from '@prisma/client';
import { decrypt } from '../lib/credentials';
import { assertProviderUsableForPatient } from './ownership.service';

const USER_SELECT = {
  id: true,
  email: true,
  username: true,
  role: true,
  firstName: true,
  lastName: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface GetAllPatientsFilters {
  ownerId: number;
  providerId?: number;
}

export async function getAllPatients(filters: GetAllPatientsFilters) {
  const { ownerId, providerId } = filters;
  return prisma.patientProfile.findMany({
    // Unassigned patients (providerId: null) stay visible alongside whichever
    // provider's panel is being filtered — the confirmed safe default.
    where: {
      user: { ownerId },
      ...(providerId !== undefined && { OR: [{ providerId }, { providerId: null }] }),
    },
    include: { user: { select: USER_SELECT } },
    orderBy: { createdAt: 'desc' },
  });
}

export async function getPatientById(id: number) {
  return prisma.patientProfile.findUnique({
    where: { id },
    include: { user: { select: USER_SELECT } },
  });
}

export async function getPatientByUserId(userId: number) {
  return prisma.patientProfile.findUnique({
    where: { userId },
    include: { user: { select: USER_SELECT } },
  });
}

export async function getPatientCredentials(id: number) {
  const profile = await prisma.patientProfile.findUnique({
    where: { id },
    select: { user: { select: { email: true, username: true, encryptedPassword: true } } },
  });
  if (!profile) throw new AppError('Patient not found', 404);

  return {
    identifier: profile.user.email ?? profile.user.username ?? null,
    password: profile.user.encryptedPassword ? decrypt(profile.user.encryptedPassword) : null,
  };
}

interface UpdatePatientInput {
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  gender?: Gender | null;
  healthIssue?: string | null;
  avatarUrl?: string | null;
  phone?: string | null;
  address?: string | null;
  touchBaseThresholdDays?: number | null;
  touchBaseRemindersPaused?: boolean;
  providerId?: number | null;
}

export async function updatePatient(id: number, input: UpdatePatientInput) {
  const { firstName, lastName, dateOfBirth, gender, healthIssue, avatarUrl, phone, address, touchBaseThresholdDays, touchBaseRemindersPaused, providerId } = input;

  if (dateOfBirth !== undefined && isNaN(new Date(dateOfBirth).getTime())) {
    throw new AppError('Invalid dateOfBirth format', 400);
  }

  return prisma.$transaction(async (tx) => {
    const profile = await tx.patientProfile.findUnique({
      where: { id },
      select: { userId: true, providerId: true },
    });
    if (!profile) throw new AppError('Patient not found', 404);
    // Edit forms send the current value back unchanged, so only a real change needs checking.
    if (providerId != null && providerId !== profile.providerId) {
      await assertProviderUsableForPatient(providerId, id);
    }

    if (firstName !== undefined || lastName !== undefined) {
      await tx.user.update({
        where: { id: profile.userId },
        data: {
          ...(firstName !== undefined && { firstName }),
          ...(lastName !== undefined && { lastName }),
        },
      });
    }

    return tx.patientProfile.update({
      where: { id },
      data: {
        ...(dateOfBirth !== undefined && { dateOfBirth: new Date(dateOfBirth) }),
        ...(gender !== undefined && { gender }),
        ...(healthIssue !== undefined && { healthIssue }),
        ...(avatarUrl !== undefined && { avatarUrl }),
        ...(phone !== undefined && { phone }),
        ...(address !== undefined && { address }),
        // Changing the threshold (including reverting to the global default) restarts the
        // recurring reminder cycle from this moment — it is not a "last contacted" event.
        ...(touchBaseThresholdDays !== undefined && { touchBaseThresholdDays, thresholdSetAt: new Date() }),
        // Resuming (pausing = false) starts a fresh cycle, same as setting a new threshold —
        // whatever time already elapsed while paused shouldn't count against the patient.
        ...(touchBaseRemindersPaused !== undefined && {
          touchBaseRemindersPaused,
          ...(touchBaseRemindersPaused === false && { thresholdSetAt: new Date() }),
        }),
        ...(providerId !== undefined && { providerId }),
      },
      include: { user: { select: USER_SELECT } },
    });
  });
}

// ─── Touch-base ───────────────────────────────────────────────────────────────

export async function markContacted(patientId: number, contactedAt?: Date) {
  const profile = await prisma.patientProfile.findUnique({ where: { id: patientId } });
  if (!profile) throw new AppError('Patient not found', 404);
  return prisma.patientProfile.update({
    where: { id: patientId },
    // Offline-queued "mark contacted" taps keep the time they actually happened.
    data: { lastContactAt: contactedAt ?? new Date() },
    include: { user: { select: USER_SELECT } },
  });
}

export async function getTouchBaseSettings(ownerId: number) {
  return prisma.touchBaseSettings.upsert({
    where: { ownerId },
    create: { ownerId },
    update: {},
  });
}

export async function updateTouchBaseSettings(ownerId: number, defaultThresholdDays: number) {
  return prisma.touchBaseSettings.upsert({
    where: { ownerId },
    create: { ownerId, defaultThresholdDays },
    update: { defaultThresholdDays },
  });
}
