import { assertProductionConfig } from './assert-production-config';

jest.mock('./jwt-config', () => ({ jwtSecret: jest.fn() }));

describe('assertProductionConfig Sabrina key source', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'production',
      JWT_SECRET: 'jwt-placeholder',
      SSN_ENCRYPTION_KEY: 'ssn-placeholder',
      LOGIN_RSA_PRIVATE_KEY: 'x',
      TWILIO_AUTH_TOKEN: 'x',
      TWILIO_ACCOUNT_SID: 'x',
      TWILIO_PHONE_NUMBER: 'x',
      BACKEND_URL: 'https://backend.example.test',
      SABRINA_API_URL: 'https://sabrina.example.test',
      SABRINA_VERIFICATION_CODE: 'x',
      VERIFICATIONS_API_TOKEN: 'x',
      AI_SERVICE_TOKEN: 'x',
      DATABASE_URL: 'x',
      CORS_ORIGINS: 'x',
    };
    jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('accepts Key Vault settings', () => {
    process.env.AZURE_KEY_VAULT_URL = 'https://vault.example.test/';
    process.env.AZURE_KEY_VAULT_APIM_SECRET_NAME = 'test-secret-name';
    expect(() => assertProductionConfig()).not.toThrow();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('accepts the env key but warns that Key Vault is preferred', () => {
    process.env.SABRINA_SUBSCRIPTION_KEY = 'placeholder';
    expect(() => assertProductionConfig()).not.toThrow();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('rejects incomplete Key Vault settings with no env key', () => {
    process.env.AZURE_KEY_VAULT_URL = 'https://vault.example.test/';
    expect(() => assertProductionConfig()).toThrow(
      'AZURE_KEY_VAULT_APIM_SECRET_NAME',
    );
  });
});
