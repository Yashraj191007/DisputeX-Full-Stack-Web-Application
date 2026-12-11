import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { AppRole } from '../types/app.types';
import { envConfig } from '../config/env.config';
import { AppError } from '../interfaces/error.interface';
import { userRepository } from '../repositories/user.repository';

export interface AuthUser {
  userId: string;
  role: AppRole;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export const authenticate = (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ status: 'error', message: 'Unauthorized' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, envConfig.jwtSecret) as { userId: string; role: AppRole };
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ status: 'error', message: 'Invalid token' });
  }
};

export const requireRole = (roles: AppRole[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ status: 'error', message: 'Forbidden' });
    }
    next();
  };
};

/**
 * Verifies that an authenticated user is authorized to access a specific dispute:
 * - ADMIN users can access any dispute.
 * - MERCHANT users can only access disputes whose Merchant.contactEmail matches User.email.
 */
export async function authorizeDisputeAccess(
  user: AuthUser | undefined,
  dispute: { id: string; merchant?: { contactEmail?: string | null } | null },
  userRepo: Pick<typeof userRepository, 'findById'> = userRepository
): Promise<void> {
  if (!user) {
    throw new AppError('Unauthorized.', 401, 'UNAUTHORIZED');
  }

  if (user.role === 'ADMIN') {
    return;
  }

  if (user.role === 'MERCHANT') {
    const dbUser = await userRepo.findById(user.userId);
    if (!dbUser || !dispute.merchant?.contactEmail || dispute.merchant.contactEmail !== dbUser.email) {
      throw new AppError('Forbidden: you are not authorized to access this dispute.', 403, 'FORBIDDEN');
    }
    return;
  }

  throw new AppError('Forbidden.', 403, 'FORBIDDEN');
}
