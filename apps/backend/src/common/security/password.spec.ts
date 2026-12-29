import {
  PASSWORD_PATTERN,
  passwordContainsIdentity,
  passwordPolicyError,
} from './password';

describe('password policy', () => {
  const identity = {
    email: 'jane.operator@example.com',
    firstName: 'Jane',
    lastName: 'Operator',
  };

  it('accepts a password that meets length and character rules', () => {
    expect(PASSWORD_PATTERN.test('SecurePass1!')).toBe(true);
    expect(passwordPolicyError('SecurePass1!', identity)).toBeNull();
  });

  it('rejects passwords that miss a required character class or length', () => {
    expect(passwordPolicyError('SecurePass12', identity)).toMatch(/special character/);
    expect(passwordPolicyError('securepass1!', identity)).toMatch(/uppercase/);
    expect(passwordPolicyError('Short1!', identity)).toMatch(/12 to 72/);
    expect(passwordPolicyError(`Aa1!${'x'.repeat(70)}`, identity)).toMatch(/12 to 72/);
  });

  it('rejects passwords that contain the user name or email', () => {
    expect(passwordContainsIdentity('JaneSecure1!', identity)).toBe(true);
    expect(passwordPolicyError('xxOperator1!A', identity)).toMatch(/name or email/);
    expect(passwordPolicyError('jane.operatorXX1!', identity)).toMatch(/name or email/);
    expect(passwordPolicyError('SecurePass1!', identity)).toBeNull();
  });
});
