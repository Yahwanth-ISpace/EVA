export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 72;
export const PASSWORD_PATTERN =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,72}$/;
export const PASSWORD_POLICY_MESSAGE =
  "Password must be 12 to 72 characters and include uppercase, lowercase, a number, and a special character";

export type PasswordIdentity = {
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
};

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function identityTokens(identity: PasswordIdentity): string[] {
  const email = identity.email?.trim().toLowerCase() ?? "";
  const local = email.includes("@") ? email.slice(0, email.indexOf("@")) : email;
  const first = identity.firstName?.trim() ?? "";
  const last = identity.lastName?.trim() ?? "";
  const full =
    identity.fullName?.trim() || [first, last].filter(Boolean).join(" ");
  const parts = full.split(/\s+/).filter(Boolean);
  return [email, local, first, last, full, ...parts]
    .map(compact)
    .filter((token) => token.length >= 3);
}

export function passwordPolicyError(
  password: string,
  identity?: PasswordIdentity,
): string | null {
  if (!PASSWORD_PATTERN.test(password)) return PASSWORD_POLICY_MESSAGE;
  if (identity) {
    const haystack = compact(password);
    if (identityTokens(identity).some((token) => haystack.includes(token))) {
      return "Password must not contain your name or email";
    }
  }
  return null;
}
