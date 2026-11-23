import { RU } from '../../core/i18n/ru';

const recordStatuses: Record<string, string> = {
  Uploaded: RU.statusUploaded,
  Validating: RU.statusValidating,
  Queued: RU.statusQueued,
  Processing: RU.statusProcessing,
  Done: RU.statusDone,
  Failed: RU.statusFailed,
};

const reportStatuses: Record<string, string> = {
  Pending: RU.reportPending,
  Accepted: RU.reportAccepted,
  Rejected: RU.reportRejected,
};

const roles: Record<string, string> = {
  Doctor: RU.roleDoctor,
  Admin: RU.roleAdmin,
  Patient: RU.rolePatient,
};

const failures: Record<string, string> = {
  PATIENT_SEX_REQUIRED: RU.failureSex,
  SIGNAL_STORE_FAILED: RU.failureStore,
};

const logLevels: Record<string, string> = {
  Information: RU.logInfo,
  Warning: RU.logWarning,
  Error: RU.logError,
};

export function recordStatusLabel(status: string): string {
  return recordStatuses[status] ?? status;
}

export function reportStatusLabel(status: string): string {
  return reportStatuses[status] ?? status;
}

export function roleLabel(role: string): string {
  return roles[role] ?? role;
}

export function logLevelLabel(level: string): string {
  return logLevels[level] ?? level;
}

export function failureLabel(code: string | null | undefined): string | null {
  if (!code) {
    return null;
  }
  return failures[code] ?? code;
}

export function sexLabel(sex: string | null | undefined): string {
  if (!sex) {
    return '—';
  }
  const value = sex.trim().toLowerCase();
  if (value === 'male' || value === 'мужской' || value === 'm') {
    return RU.sexMale;
  }
  if (value === 'female' || value === 'женский' || value === 'f') {
    return RU.sexFemale;
  }
  return sex;
}

export function formatRuDate(value: string | null | undefined): string {
  if (!value) {
    return '—';
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) {
    return `${iso[3]}.${iso[2]}.${iso[1]}`;
  }
  return value;
}

function parseDate(value: string): Date | null {
  const ru = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value.trim());
  if (ru) {
    const date = new Date(Number(ru[3]), Number(ru[2]) - 1, Number(ru[1]));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!iso) {
    return null;
  }
  const date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function ageText(birthDate: string | null | undefined, today = new Date()): string {
  if (!birthDate) {
    return '—';
  }
  const born = parseDate(birthDate);
  if (!born) {
    return '—';
  }
  let age = today.getFullYear() - born.getFullYear();
  const month = today.getMonth() - born.getMonth();
  if (month < 0 || (month === 0 && today.getDate() < born.getDate())) {
    age -= 1;
  }
  if (age < 0 || age > 130) {
    return '—';
  }
  return `${age} ${yearWord(age)}`;
}

function yearWord(age: number): string {
  const abs = Math.abs(age) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) {
    return 'лет';
  }
  if (last === 1) {
    return 'год';
  }
  if (last >= 2 && last <= 4) {
    return 'года';
  }
  return 'лет';
}

export function recordingDuration(startedAt: string, endedAt: string): string {
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return '—';
  }
  const totalSec = Math.round((end - start) / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours} ч ${minutes} мин`;
  }
  if (minutes > 0) {
    return `${minutes} мин ${seconds} с`;
  }
  return `${seconds} с`;
}

export function offsetStamp(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function offsetClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) {
    return '—';
  }
  if (size < 1024) {
    return `${size} Б`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} КБ`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
}

export function unusableText(ratio: number): string {
  if (!Number.isFinite(ratio)) {
    return '—';
  }
  const percent = ratio <= 1 ? ratio * 100 : ratio;
  return `${percent.toFixed(1)} %`;
}

export function metric(value: number | null | undefined, digits = 0): string {
  if (value == null || Number.isNaN(value)) {
    return '—';
  }
  return value.toFixed(digits);
}

export function personName(
  last: string | null | undefined,
  first: string | null | undefined,
  middle?: string | null,
): string {
  const parts = [last, first, middle].map((part) => part?.trim()).filter((part): part is string => !!part);
  return parts.length ? parts.join(' ') : '—';
}

export function patientWaitText(status: string): string {
  if (status === 'Failed') {
    return RU.statusFailed;
  }
  if (status === 'Queued' || status === 'Processing' || status === 'Validating') {
    return RU.analysisRunning;
  }
  if (status === 'Done') {
    return RU.reportAfterAccept;
  }
  return RU.waitingDoctor;
}

export function doctorWaitText(status: string, failure: string | null): string {
  if (status === 'Failed') {
    return failureLabel(failure) ?? RU.statusFailed;
  }
  if (status === 'Queued' || status === 'Processing' || status === 'Validating') {
    return RU.analysisRunning;
  }
  return RU.doctorAwaiting;
}

export function matchesQuery(query: string, ...parts: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return parts.some((part) => (part ?? '').toLowerCase().includes(needle));
}
