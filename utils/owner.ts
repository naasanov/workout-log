import { getUserEmail } from '../services/nutrition/usage';

// OWNER_EMAIL holds the owner's email or user uuid, compared case-insensitively.
export function isOwner(ownerId: string, userUuid: string, userEmail: string | null): boolean {
  const target = ownerId.trim().toLowerCase();
  if (userEmail && userEmail.toLowerCase() === target) return true;
  return userUuid.toLowerCase() === target;
}

// True when OWNER_EMAIL is set and names this user by email or uuid.
export async function callerIsOwner(userUuid: string): Promise<boolean> {
  const ownerId = process.env.OWNER_EMAIL;
  return !!ownerId && isOwner(ownerId, userUuid, await getUserEmail(userUuid));
}
