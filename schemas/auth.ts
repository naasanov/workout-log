import { z } from 'zod';

// Same rules the sign-up form enforces client-side. bcrypt ignores bytes past 72.
export const newPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')
  .regex(/[A-Z]/, 'Password must include an uppercase letter')
  .regex(/[a-z]/, 'Password must include a lowercase letter')
  .regex(/\d/, 'Password must include a number')
  .regex(/[^\w\s]/, 'Password must include a symbol');

export const loginBodySchema = z.object({
  email: z.string().min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});

export const signupBodySchema = z.object({
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email address'),
  password: newPasswordSchema,
  inviteCode: z.string().trim().min(1, 'Invite code is required').max(32, "That invite code isn't valid"),
});

export const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: newPasswordSchema,
});

export const googleStartQuerySchema = z.object({
  intent: z.enum(['signin', 'signup', 'reauth']).default('signin'),
  invite: z.string().trim().max(32).optional(),
});

export const googleCompleteBodySchema = z.object({
  inviteCode: z.string().trim().min(1, 'Invite code is required').max(32, "That invite code isn't valid"),
});

export const emailOnlyBodySchema = z.object({
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email address'),
});

export const resetPasswordBodySchema = z.object({
  token: z.string().min(1, 'Reset link is invalid').max(200, 'Reset link is invalid'),
  newPassword: newPasswordSchema,
});

export const googleNativeBodySchema = z.object({
  idToken: z.string().min(1, 'Google ID token is required').max(8192, 'Google ID token is invalid'),
  intent: z.enum(['signin', 'signup', 'reauth']).default('signin'),
  invite: z.string().trim().max(32).optional(),
});
