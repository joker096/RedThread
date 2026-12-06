export type SwipeAction = 'like' | 'pass' | 'none';

export function getSwipeActionFromDelta(delta: number, threshold = 80): SwipeAction {
  if (!Number.isFinite(delta) || !Number.isFinite(threshold) || threshold <= 0) return 'none';
  if (delta >= threshold) return 'like';
  if (delta <= -threshold) return 'pass';
  return 'none';
}