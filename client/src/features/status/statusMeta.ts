import { Check, CircleDashed, Hand, LoaderCircle, OctagonX, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { StatusKind } from './plan';

export const STATUS_META: Record<StatusKind, { label: string; icon: LucideIcon }> = {
  done: { label: 'Done', icon: Check },
  'in-progress': { label: 'In progress', icon: LoaderCircle },
  review: { label: 'Needs your review', icon: Hand },
  'needs-owner': { label: 'Needs you', icon: UserRound },
  blocked: { label: 'Blocked', icon: OctagonX },
  'not-started': { label: 'Not started', icon: CircleDashed },
};

/** CSS module class suffix per kind (see Status.module.scss). */
export const KIND_CLASS: Record<StatusKind, string> = {
  done: 'kDone',
  'in-progress': 'kProgress',
  review: 'kReview',
  'needs-owner': 'kOwner',
  blocked: 'kBlocked',
  'not-started': 'kIdle',
};

/** Kinds that expand by default because they want attention. */
export const OPEN_KINDS: StatusKind[] = ['in-progress', 'review', 'needs-owner', 'blocked'];
