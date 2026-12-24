import { Request } from 'express';
import { Role } from '@prisma/client';
import prisma from '../lib/prisma';
import { getPatientByUserId } from '../services/patient.service';
import { getProviderByUserId } from '../services/provider.service';
import { getOwnerIdForUser } from '../services/ownership.service';
import { AppError } from './errorHandler';

/**
 * Shared access check for every patient-scoped endpoint across the app.
 *
 * - PATIENT: only their own record.
 * - ADMIN: every patient they own, and no one else's. Another admin's patient is reported as
 *   not found, exactly like an id that doesn't exist.
 * - STAFF: limited to their admin's patients, and within those only patients on their own provider panel — UNLESS the patient has no
 *   provider assigned (providerId === null), which stays visible to every STAFF
 *   member. This "opt-in restriction" default means assigning a patient to a
 *   provider is what narrows access, not the other way around — safer for a live
 *   system than defaulting new/unassigned patients to invisible.
 */
export async function assertPatientAccess(req: Request, patientId: number): Promise<void> {
  if (req.user!.role === Role.PATIENT) {
    const own = await getPatientByUserId(req.user!.id);
    if (!own || own.id !== patientId) throw new AppError('Forbidden', 403);
    return;
  }

  const [ownerId, patient] = await Promise.all([
    getOwnerIdForUser(req.user!),
    prisma.patientProfile.findUnique({
      where: { id: patientId },
      select: { providerId: true, user: { select: { ownerId: true } } },
    }),
  ]);
  if (!patient || patient.user.ownerId !== ownerId) throw new AppError('Patient not found', 404);

  if (req.user!.role === Role.STAFF && patient.providerId !== null) {
    const provider = await getProviderByUserId(req.user!.id);
    if (!provider || patient.providerId !== provider.id) throw new AppError('Forbidden', 403);
  }
}
