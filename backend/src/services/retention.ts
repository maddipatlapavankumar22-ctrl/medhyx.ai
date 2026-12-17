export interface RetentionInput {
  initialRetention: number; // R0 (0..100)
  stabilityDays: number; // S (days, >= 0.25)
  lastReviewedAt: Date | string;
  reviewCount: number;
  lastScore?: number;
}

export interface RetentionForecastPoint {
  day: number;
  retentionPercent: number;
}

export interface RetentionEvaluation {
  currentRetention: number;
  elapsedDays: number;
  stabilityDays: number;
  initialRetention: number;
  daysUntilThreshold: number;
  nextReviewAt: string;
  priority: 'high' | 'medium' | 'low';
  statusLabel: 'Needs Urgent Review' | 'Review Soon' | 'Stable Memory';
  forecast: RetentionForecastPoint[];
}

export const RETENTION_MODEL_DISCLAIMER =
  'Retention estimates are calculated using the Ebbinghaus exponential decay model R(t) = R₀ × e^(-t/S) from your logged study sessions, quizzes, and revisions. Estimates improve as more real activity is recorded.';

/**
 * Computes R(t) = R0 * e^(-t / S), clamped to [0, 100] and rounded to 1 decimal place.
 */
export function computeRetentionPercent(
  initialRetention: number,
  stabilityDays: number,
  elapsedDays: number,
): number {
  const r0 = Math.max(0, Math.min(100, Number.isFinite(initialRetention) ? initialRetention : 0));
  const s = Math.max(0.25, Number.isFinite(stabilityDays) ? stabilityDays : 1);
  const t = Math.max(0, Number.isFinite(elapsedDays) ? elapsedDays : 0);
  const raw = r0 * Math.exp(-t / s);
  return Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10;
}

/**
 * Solves R(t) = threshold => t = -S * ln(threshold / R0).
 * Returns 0 if R0 is already at or below threshold.
 */
export function computeDaysUntilThreshold(
  initialRetention: number,
  stabilityDays: number,
  thresholdPercent = 70,
): number {
  const r0 = Math.max(0, Math.min(100, initialRetention));
  const s = Math.max(0.25, stabilityDays);
  const threshold = Math.max(1, Math.min(99, thresholdPercent));
  if (r0 <= threshold) return 0;
  const days = -s * Math.log(threshold / r0);
  return Math.round(Math.max(0, days) * 100) / 100;
}

export function evaluateRetentionRecord(
  record: RetentionInput,
  now: Date = new Date(),
): RetentionEvaluation {
  const lastDate =
    record.lastReviewedAt instanceof Date ? record.lastReviewedAt : new Date(record.lastReviewedAt);
  const elapsedMs = Math.max(0, now.getTime() - lastDate.getTime());
  const elapsedDays = elapsedMs / (1000 * 60 * 60 * 24);

  const currentRetention = computeRetentionPercent(
    record.initialRetention,
    record.stabilityDays,
    elapsedDays,
  );
  const totalDaysToThreshold = computeDaysUntilThreshold(
    record.initialRetention,
    record.stabilityDays,
    70,
  );
  const remainingDays = Math.max(0, Math.round((totalDaysToThreshold - elapsedDays) * 100) / 100);
  const nextReviewDate = new Date(lastDate.getTime() + Math.max(0.5, totalDaysToThreshold) * 86400000);

  let priority: 'high' | 'medium' | 'low' = 'low';
  let statusLabel: 'Needs Urgent Review' | 'Review Soon' | 'Stable Memory' = 'Stable Memory';
  if (currentRetention < 60) {
    priority = 'high';
    statusLabel = 'Needs Urgent Review';
  } else if (currentRetention < 78) {
    priority = 'medium';
    statusLabel = 'Review Soon';
  }

  const forecastDays = [0, 1, 2, 4, 7, 14, 30];
  const forecast = forecastDays.map((day) => ({
    day,
    retentionPercent: computeRetentionPercent(record.initialRetention, record.stabilityDays, day),
  }));

  return {
    currentRetention,
    elapsedDays: Math.round(elapsedDays * 100) / 100,
    stabilityDays: Math.round(record.stabilityDays * 100) / 100,
    initialRetention: Math.round(record.initialRetention * 10) / 10,
    daysUntilThreshold: remainingDays,
    nextReviewAt: nextReviewDate.toISOString(),
    priority,
    statusLabel,
    forecast,
  };
}

export function updateRetentionAfterReview(
  previous: { initialRetention: number; stabilityDays: number; reviewCount: number } | null,
  scorePercent: number,
  durationMinutes = 25,
  now: Date = new Date(),
): {
  initialRetention: number;
  stabilityDays: number;
  reviewCount: number;
  nextReviewAt: Date;
  priority: 'high' | 'medium' | 'low';
} {
  const clampedScore = Math.max(0, Math.min(100, Number.isFinite(scorePercent) ? scorePercent : 70));
  const durationFactor = Math.min(1.2, Math.max(0.85, durationMinutes / 30));

  const prevStability = previous ? Math.max(0.5, previous.stabilityDays) : 2.0;
  const prevReviews = previous ? previous.reviewCount : 0;

  let nextStability: number;
  if (clampedScore >= 85) {
    nextStability = Math.min(90, prevStability * (1.75 + Math.min(0.4, prevReviews * 0.08)) * durationFactor);
  } else if (clampedScore >= 70) {
    nextStability = Math.min(60, prevStability * 1.35 * durationFactor);
  } else if (clampedScore >= 50) {
    nextStability = Math.max(1.0, prevStability * 0.95);
  } else {
    nextStability = Math.max(0.5, prevStability * 0.65);
  }

  // R0 reflects immediate post-review recall strength
  const initialRetention = Math.round(Math.max(45, Math.min(100, 35 + clampedScore * 0.65)) * 10) / 10;
  const stabilityDays = Math.round(nextStability * 100) / 100;
  const daysToReview = Math.max(0.5, computeDaysUntilThreshold(initialRetention, stabilityDays, 70));
  const nextReviewAt = new Date(now.getTime() + daysToReview * 86400000);
  const priority: 'high' | 'medium' | 'low' =
    clampedScore < 60 ? 'high' : clampedScore < 80 ? 'medium' : 'low';

  return {
    initialRetention,
    stabilityDays,
    reviewCount: prevReviews + 1,
    nextReviewAt,
    priority,
  };
}
