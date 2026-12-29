import { Matches, MaxLength, MinLength } from 'class-validator';

export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt ignores bytes after 72, so longer secrets would not be fully hashed. */
export const PASSWORD_MAX_LENGTH = 72;
export const BCRYPT_ROUNDS = 12;
export const DEFAULT_PASSWORD_MAX_AGE_DAYS = 90;
export const DEFAULT_PASSWORD_HISTORY_COUNT = 5;

/** 12–72 characters with upper, lower, a digit, and a special character. */
export const PASSWORD_PATTERN =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,72}$/;

export const PASSWORD_POLICY_MESSAGE =
  'Password must be 12 to 72 characters and include uppercase, lowercase, a number, and a special character';

export type PasswordIdentity = {
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
};

export function PasswordPolicy(): PropertyDecorator {
  return (target, propertyKey) => {
    MinLength(PASSWORD_MIN_LENGTH)(target, propertyKey);
    MaxLength(PASSWORD_MAX_LENGTH)(target, propertyKey);
    Matches(PASSWORD_PATTERN, {
      message: PASSWORD_POLICY_MESSAGE,
    })(target, propertyKey);
  };
}

function envInt(name: string, fallback: number, min: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) return fallback;
  return value;
}

/** Days before a password expires. `0` disables expiration. */
export function passwordMaxAgeDays(): number {
  return envInt('PASSWORD_MAX_AGE_DAYS', DEFAULT_PASSWORD_MAX_AGE_DAYS, 0);
}

/** How many previous passwords cannot be reused, including the current one. */
export function passwordHistoryCount(): number {
  return envInt('PASSWORD_HISTORY_COUNT', DEFAULT_PASSWORD_HISTORY_COUNT, 1);
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function identityTokens(identity: PasswordIdentity): string[] {
  const email = identity.email?.trim().toLowerCase() ?? '';
  const local = email.includes('@') ? email.slice(0, email.indexOf('@')) : email;
  const first = identity.firstName?.trim() ?? '';
  const last = identity.lastName?.trim() ?? '';
  const full = identity.fullName?.trim() || [first, last].filter(Boolean).join(' ');
  const parts = full.split(/\s+/).filter(Boolean);
  return [email, local, first, last, full, ...parts]
    .map(compact)
    .filter((token) => token.length >= 3);
}

export function passwordContainsIdentity(
  password: string,
  identity: PasswordIdentity,
): boolean {
  const haystack = compact(password);
  if (!haystack) return false;
  return identityTokens(identity).some((token) => haystack.includes(token));
}

export function passwordPolicyError(
  password: string,
  identity?: PasswordIdentity,
): string | null {
  if (typeof password !== 'string' || !PASSWORD_PATTERN.test(password)) {
    return PASSWORD_POLICY_MESSAGE;
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_LENGTH) {
    return PASSWORD_POLICY_MESSAGE;
  }
  if (identity && passwordContainsIdentity(password, identity)) {
    return 'Password must not contain your name or email';
  }
  return null;
}
