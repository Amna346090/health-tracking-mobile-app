import { Request, Response, NextFunction } from 'express';
import * as medicationService from '../services/medication.service';
import { getOwnerIdForUser } from '../services/ownership.service';

export async function getAllMedications(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const meds = await medicationService.getAllMedications(await getOwnerIdForUser(req.user!), search);
    res.json({ status: 'ok', data: meds });
  } catch (err) { next(err); }
}

export async function getMedicationById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) { res.status(400).json({ status: 'error', message: 'Invalid medication ID' }); return; }
    const med = await medicationService.getMedicationById(id, await getOwnerIdForUser(req.user!));
    res.json({ status: 'ok', data: med });
  } catch (err) { next(err); }
}

export async function createMedication(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { name, dosage, doseAmount, doseUnit, form, quantityPerDose, foodInstruction, instructions, prescribingNotes } = req.body;
    if (!name?.trim()) {
      res.status(400).json({ status: 'error', message: 'name is required' });
      return;
    }
    if (quantityPerDose !== undefined && (!Number.isInteger(quantityPerDose) || quantityPerDose < 1)) {
      res.status(400).json({ status: 'error', message: 'quantityPerDose must be a positive integer' });
      return;
    }
    const med = await medicationService.createMedication(await getOwnerIdForUser(req.user!), {
      name: name.trim(),
      dosage: dosage?.trim() || undefined,
      doseAmount,
      doseUnit,
      form,
      quantityPerDose,
      foodInstruction,
      instructions,
      prescribingNotes,
    });
    res.status(201).json({ status: 'ok', data: med });
  } catch (err) { next(err); }
}

export async function deleteMedication(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) { res.status(400).json({ status: 'error', message: 'Invalid medication ID' }); return; }
    await medicationService.deleteMedication(id, await getOwnerIdForUser(req.user!));
    res.json({ status: 'ok', data: { id } });
  } catch (err) { next(err); }
}

export async function updateMedication(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) { res.status(400).json({ status: 'error', message: 'Invalid medication ID' }); return; }
    const { name, dosage, doseAmount, doseUnit, form, quantityPerDose, foodInstruction, instructions, prescribingNotes } = req.body;
    if (quantityPerDose !== undefined && (!Number.isInteger(quantityPerDose) || quantityPerDose < 1)) {
      res.status(400).json({ status: 'error', message: 'quantityPerDose must be a positive integer' });
      return;
    }
    const med = await medicationService.updateMedication(id, await getOwnerIdForUser(req.user!), {
      name,
      dosage,
      doseAmount,
      doseUnit,
      form,
      quantityPerDose,
      foodInstruction,
      instructions,
      prescribingNotes,
    });
    res.json({ status: 'ok', data: med });
  } catch (err) { next(err); }
}
