import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import env from '../config/env';
import User, { IUser } from '../models/User';
import { ForbiddenError, UnauthorizedError } from '../utils/apiError';

// Passport's own types declare `Express.Request.user?: Express.User` — augment
// its designated extension point instead of redeclaring `user` ourselves,
// since TS requires merged declarations of the same property to match exactly.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- required TS pattern for augmenting Express's types
  namespace Express {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- extension point, not meant to add members here
    interface User extends IUser {}
  }
}

interface JwtPayload {
  id: string;
  role: string;
}

/**
 * Protect routes — requires valid JWT token
 */
export const protect = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token: string | undefined;

    // Check Authorization header
    if (req.headers.authorization?.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    // Check cookies
    if (!token && req.cookies?.token) {
      token = req.cookies.token;
    }

    if (!token) {
      throw new UnauthorizedError('Please login to access this resource');
    }

    // Verify token
    const decoded = jwt.verify(token, env.JWT_SECRET) as JwtPayload;

    // Check if user still exists
    const user = await User.findById(decoded.id).select('-password');
    if (!user) {
      throw new UnauthorizedError('User no longer exists');
    }

    if (!user.isActive) {
      throw new UnauthorizedError('Your account has been deactivated');
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      next(error);
    } else {
      next(new UnauthorizedError('Invalid or expired token'));
    }
  }
};

/**
 * Does this request carry a valid login? For public routes that show a
 * little more to logged-in people. Never use it to guard an action.
 */
export const hasValidSession = (req: Request): boolean => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer') ? header.split(' ')[1] : req.cookies?.token;
  if (!token) return false;
  try {
    jwt.verify(token, env.JWT_SECRET);
    return true;
  } catch {
    return false;
  }
};

/**
 * Restrict to specific roles
 */
export const authorize = (...roles: string[]) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError('Please login first'));
      return;
    }

    // Authenticated but wrong role → 403, not 401. The frontend treats 401 as
    // "session expired" and force-redirects to /login, so returning 401 here
    // bounced logged-in users to the login page instead of telling them they
    // lack permission.
    if (!roles.includes(req.user.role)) {
      next(new ForbiddenError(`Role '${req.user.role}' is not authorized to access this resource`));
      return;
    }

    next();
  };
};
