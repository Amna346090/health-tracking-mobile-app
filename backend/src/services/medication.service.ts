import prisma from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { FoodInstruction } from '@prisma/client';

export interface CreateMedicationInput {
  name: string;
  dosage?: string;
  doseAmount?: number;
  doseUnit?: string;
  form?: string;
  quantityPerDose?: number;
  foodInstruction?: FoodInstruction;
  instructions?: string;
  prescribingNotes?: string;
}

export async function getAllMedications(ownerId: number, search?: string) {
  return prisma.medication.findMany({
    where: {
      ownerId,
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' as const } },
          { dosage: { contains: search, mode: 'insensitive' as const } },
        ],
      }),
    },
    include: { _count: { select: { assignments: { where: { active: true } } } } },
    orderBy: { name: 'asc' },
  });
}

export async function getMedicationById(id: number, ownerId: number) {
  const med = await prisma.medication.findFirst({
    where: { id, ownerId },
    include: { _count: { select: { assignments: { where: { active: true } } } } },
  });
  if (!med) throw new AppError('Medication not found', 404);
  return med;
}

export async function createMedication(ownerId: number, data: CreateMedicationInput) {
  return prisma.medication.create({
    data: { ...data, ownerId },
    include: { _count: { select: { assignments: { where: { active: true } } } } },
  });
}

export async function updateMedication(id: number, ownerId: number, data: Partial<CreateMedicationInput>) {
  const exists = await prisma.medication.findFirst({ where: { id, ownerId } });
  if (!exists) throw new AppError('Medication not found', 404);
  return prisma.medication.update({ where: { id }, data });
}

export async function deleteMedication(id: number, ownerId: number) {
  const exists = await prisma.medication.findFirst({ where: { id, ownerId } });
  if (!exists) throw new AppError('Medication not found', 404);

  const assignmentCount = await prisma.medicationAssignment.count({ where: { medicationId: id } });
  if (assignmentCount > 0) {
    throw new AppError(
      `Cannot delete: ${assignmentCount} client assignment(s) reference this protocol. Remove those assignments first.`,
      409,
    );
  }

  await prisma.medication.delete({ where: { id } });
}
