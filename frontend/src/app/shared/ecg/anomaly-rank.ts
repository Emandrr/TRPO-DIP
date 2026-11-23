import { EcgAnomaly } from '../../core/api/api.models';

const weight: Record<string, number> = {
  PAUSE: 100,
  HR: 90,
  ST: 80,
  QTC: 70,
  RR_DEV: 55,
  RR: 50,
  QRS_DUR: 40,
  QRS_SHAPE: 35,
  PR: 25,
  QT: 20,
  P_WAVE: 15,
};

const names: Record<string, string> = {
  PAUSE: 'Пауза',
  HR: 'ЧСС',
  ST: 'Смещение ST',
  QTC: 'Удлинение QTc',
  RR_DEV: 'Нестабильный RR',
  RR: 'Интервал RR',
  QRS_DUR: 'QRS',
  QRS_SHAPE: 'Форма QRS',
  PR: 'Интервал PR',
  QT: 'Интервал QT',
  P_WAVE: 'Зубец P',
};

const limit = 30;
const perCode = 8;

export function findingHeartRate(item: EcgAnomaly, mean: number | null): number | null {
  if (item.code === 'HR') {
    const value = item.valueMax ?? item.valueMin;
    if (value != null) {
      return Math.round(value);
    }
  }
  return mean == null ? null : Math.round(mean);
}

export function anomalyTitle(item: EcgAnomaly): string {
  if (item.title && item.title !== item.code) {
    return item.title;
  }
  return names[item.code] ?? item.title ?? item.code;
}

export function pickImportant(items: EcgAnomaly[]): EcgAnomaly[] {
  const local = items.filter((item) => item.endMs - item.startMs <= 3 * 3_600_000);
  const ranked = [...local].sort((a, b) => score(b) - score(a) || a.startMs - b.startMs);
  const picked: EcgAnomaly[] = [];
  const counts = new Map<string, number>();
  for (const item of ranked) {
    const count = counts.get(item.code) ?? 0;
    if (count >= perCode) {
      continue;
    }
    picked.push(item);
    counts.set(item.code, count + 1);
    if (picked.length >= limit) {
      break;
    }
  }
  if (picked.length < limit) {
    const chosen = new Set(picked);
    for (const item of ranked) {
      if (chosen.has(item)) {
        continue;
      }
      picked.push(item);
      if (picked.length >= limit) {
        break;
      }
    }
  }
  return picked.sort((a, b) => a.startMs - b.startMs);
}

function score(item: EcgAnomaly): number {
  const span = Math.max(0, item.endMs - item.startMs);
  const minutes = span / 60_000;
  const spanBoost = Math.min(minutes, 20) * 2;
  const globalPenalty = span > 3 * 3_600_000 ? 80 : 0;
  return (weight[item.code] ?? 10) + spanBoost + deviation(item) - globalPenalty;
}

function deviation(item: EcgAnomaly): number {
  const value = item.valueMax ?? item.valueMin;
  if (value == null) {
    return 0;
  }
  if (item.code === 'HR') {
    return Math.min(40, Math.abs(value - 80) / 2);
  }
  if (item.code === 'ST') {
    return Math.min(40, Math.abs(value) * 100);
  }
  if (item.code === 'PAUSE') {
    return Math.min(40, value * 10);
  }
  return 0;
}
