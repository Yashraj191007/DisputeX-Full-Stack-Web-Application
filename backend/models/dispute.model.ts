import { DisputeModel } from '../types/model.types';
import { AppDisputeStatus } from '../types/app.types';
import { BACKEND_CONSTANTS } from '../utils/constants';
import { daysSince } from '../utils/date.utils';
import { AppError } from '../interfaces/error.interface';

export type { DisputeModel };

export const TERMINAL_DISPUTE_STATUSES: readonly AppDisputeStatus[] = ['WON', 'LOST'] as const;

export const ALLOWED_TRANSITIONS: Record<AppDisputeStatus, readonly AppDisputeStatus[]> = {
  OPEN: ['UNDER_REVIEW', 'ESCALATED'],
  UNDER_REVIEW: ['WON', 'LOST', 'ESCALATED'],
  ESCALATED: ['WON', 'LOST'],
  WON: [],
  LOST: [],
};

/** Returns true if a dispute is past the escalation threshold */
export const isOverdue = (dispute: DisputeModel): boolean =>
  dispute.status === 'OPEN' &&
  daysSince(dispute.createdAt) >= BACKEND_CONSTANTS.ESCALATION_THRESHOLD_DAYS;

/** Returns true if a dispute is approaching the escalation threshold */
export const needsReminder = (dispute: DisputeModel): boolean =>
  dispute.status === 'OPEN' &&
  daysSince(dispute.createdAt) >= BACKEND_CONSTANTS.REMINDER_THRESHOLD_DAYS &&
  daysSince(dispute.createdAt) < BACKEND_CONSTANTS.ESCALATION_THRESHOLD_DAYS;

/** Returns true if the given dispute status is terminal (cannot transition further) */
export const isTerminalStatus = (status: AppDisputeStatus): boolean =>
  TERMINAL_DISPUTE_STATUSES.includes(status);

/** Returns the next valid status transitions for a given status */
export const getAllowedTransitions = (status: AppDisputeStatus): AppDisputeStatus[] => {
  return [...(ALLOWED_TRANSITIONS[status] ?? [])];
};

/** Returns true if transitioning from `from` to `to` is permitted by the state machine */
export const canTransition = (from: AppDisputeStatus, to: AppDisputeStatus): boolean =>
  (ALLOWED_TRANSITIONS[from] ?? []).includes(to);

/** Validates a dispute status transition and throws a 409 AppError if disallowed */
export const assertValidTransition = (from: AppDisputeStatus, to: AppDisputeStatus): void => {
  if (from === to) {
    throw new AppError(`Dispute is already in status ${from}.`, 409, 'INVALID_STATUS_TRANSITION');
  }
  if (isTerminalStatus(from)) {
    throw new AppError(
      `Cannot transition dispute from terminal status ${from} to ${to}.`,
      409,
      'INVALID_STATUS_TRANSITION'
    );
  }
  if (!canTransition(from, to)) {
    throw new AppError(
      `Invalid dispute status transition from ${from} to ${to}.`,
      409,
      'INVALID_STATUS_TRANSITION'
    );
  }
};
