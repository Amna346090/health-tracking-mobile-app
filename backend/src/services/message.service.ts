import { Role } from '@prisma/client';
import prisma from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { sendPushNotification } from '../lib/expoPush';
import { broadcastToUser } from '../lib/realtime';
import { getStaffRecipients } from './ownership.service';

const SENDER_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  role: true,
} as const;

export async function listMessagesForPatient(patientId: number) {
  return prisma.message.findMany({
    where: { patientId },
    orderBy: { createdAt: 'desc' },
    include: { sender: { select: SENDER_SELECT } },
  });
}

export interface CreateMessageInput {
  patientId: number;
  senderId: number;
  body: string;
}

export async function createMessage(data: CreateMessageInput) {
  const patient = await prisma.patientProfile.findUnique({
    where: { id: data.patientId },
    select: {
      id: true,
      user: { select: { id: true, ownerId: true, pushToken: true, notifPush: true } },
    },
  });
  if (!patient) throw new AppError('Patient not found', 404);

  const message = await prisma.message.create({
    data: {
      patientId: data.patientId,
      senderId: data.senderId,
      body: data.body,
    },
    include: { sender: { select: SENDER_SELECT } },
  });

  const preview = data.body.length > 120 ? `${data.body.slice(0, 117)}...` : data.body;

  if (message.sender.role === Role.PATIENT) {
    // Patient replying — notify the admin they belong to (and that admin's staff), mirroring how touch-base alerts work.
    const staffUsers = patient.user.ownerId ? await getStaffRecipients(patient.user.ownerId) : [];
    for (const staff of staffUsers) {
      prisma.notification.create({
        data: {
          userId: staff.id,
          type: 'NEW_MESSAGE',
          title: 'New client message',
          body: preview,
          patientId: data.patientId,
        },
      }).catch((e) => console.error(`[message] failed to create notification for user ${staff.id}:`, e));

      broadcastToUser(staff.id, `message:${data.patientId}`);
      broadcastToUser(staff.id, 'notification');

      if (staff.notifPush && staff.pushToken) {
        sendPushNotification(staff.pushToken, 'New client message', preview, {
          messageId: message.id,
          patientId: data.patientId,
        }).catch((e) => {
          console.error(`[message] push failed for user ${staff.id}:`, e instanceof Error ? e.message : e);
        });
      }
    }
  } else {
    prisma.notification.create({
      data: {
        userId: patient.user.id,
        type: 'NEW_MESSAGE',
        title: 'New message',
        body: preview,
        patientId: data.patientId,
      },
    }).catch((e) => console.error(`[message] failed to create notification for message ${message.id}:`, e));

    broadcastToUser(patient.user.id, `message:${data.patientId}`);
    broadcastToUser(patient.user.id, 'notification');

    if (patient.user.notifPush && patient.user.pushToken) {
      sendPushNotification(patient.user.pushToken, 'New message', preview, {
        messageId: message.id,
        patientId: data.patientId,
      }).catch((e) => {
        console.error(`[message] push failed for message ${message.id}:`, e instanceof Error ? e.message : e);
      });
    }
  }

  return message;
}

export async function markMessageRead(id: number, requestingUserId: number) {
  const message = await prisma.message.findUnique({
    where: { id },
    include: { patient: { select: { userId: true } } },
  });
  if (!message) throw new AppError('Message not found', 404);
  if (message.patient.userId !== requestingUserId) throw new AppError('Forbidden', 403);
  if (message.readAt) return message;

  return prisma.message.update({
    where: { id },
    data: { readAt: new Date() },
    include: { sender: { select: SENDER_SELECT } },
  });
}
