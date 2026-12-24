import { Role } from '@prisma/client';
import prisma from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';

/**
 * Every admin has a completely separate set of data. "Owner" always means the admin's user id:
 * patient and staff accounts carry it in User.ownerId, catalog items in Medication.ownerId, and
 * everything else (logs, notes, appointments, photos...) hangs off a patient. There is no
 * super-admin who can see across owners.
 *
 * Records outside the caller's own data are reported as "not found", never "forbidden", so
 * nobody can learn that another admin's record exists by trying ids.
 */
export async function getOwnerIdForUser(user: { id: number; role: Role }): Promise<number> {
  if (user.role === Role.ADMIN) return user.id;

  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { ownerId: true } });
  if (!row?.ownerId) throw new AppError('Forbidden', 403);
  return row.ownerId;
}

/** Who should hear about something concerning this owner's patients: the admin and their staff. */
export async function getStaffRecipients(ownerId: number) {
  return prisma.user.findMany({
    where: { OR: [{ id: ownerId }, { ownerId, role: Role.STAFF }] },
    select: { id: true, email: true, pushToken: true, notifPush: true },
  });
}

/** A provider may only be linked to a patient or appointment of the same admin. */
export async function assertProviderUsableForPatient(providerId: number, patientId: number): Promise<void> {
  const [provider, patient] = await Promise.all([
    prisma.provider.findUnique({
      where: { id: providerId },
      select: { user: { select: { id: true, role: true, ownerId: true } } },
    }),
    prisma.patientProfile.findUnique({
      where: { id: patientId },
      select: { user: { select: { ownerId: true } } },
    }),
  ]);
  const providerOwnerId = provider && (provider.user.role === Role.ADMIN ? provider.user.id : provider.user.ownerId);
  if (!providerOwnerId || providerOwnerId !== patient?.user.ownerId) {
    throw new AppError('Provider not found', 404);
  }
}

/** Uploaded files live under patients/<patientId>/ — stops a record from pointing at (and later deleting) someone else's file. */
export function assertFileKeyForPatient(key: string | null | undefined, patientId: number): void {
  if (key && !key.startsWith(`patients/${patientId}/`)) {
    throw new AppError('File does not belong to this patient', 400);
  }
}
