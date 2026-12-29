const mockLog = jest.fn();
const mockWarn = jest.fn();
const mockGetSecret = jest.fn();
const mockSecretClient = jest.fn(() => ({ getSecret: mockGetSecret }));
const mockClientSecretCredential = jest.fn();
const mockDefaultAzureCredential = jest.fn();

// NestJS 12 is ESM-only and cannot be loaded by the current Jest setup.
jest.mock('@nestjs/common', () => ({
  Logger: class {
    log = mockLog;
    warn = mockWarn;
  },
}));
jest.mock('@azure/keyvault-secrets', () => ({
  SecretClient: mockSecretClient,
}));
jest.mock('@azure/identity', () => ({
  ClientSecretCredential: mockClientSecretCredential,
  DefaultAzureCredential: mockDefaultAzureCredential,
}));

const ENV_NAMES = [
  'AZURE_KEY_VAULT_URL',
  'AZURE_KEY_VAULT_APIM_SECRET_NAME',
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'SABRINA_SUBSCRIPTION_KEY',
];

describe('getSabrinaSubscriptionKey', () => {
  const originalEnv = process.env;
  let getKey: () => Promise<string>;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    for (const name of ENV_NAMES) delete process.env[name];
    process.env.AZURE_KEY_VAULT_URL = 'https://vault.example.test/';
    process.env.AZURE_KEY_VAULT_APIM_SECRET_NAME = 'test-secret-name';
    // Fresh module per test so the in-memory cache starts empty.
    jest.isolateModules(() => {
      getKey =
        require('./sabrina-subscription-key').getSabrinaSubscriptionKey;
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  const logText = () =>
    JSON.stringify([...mockLog.mock.calls, ...mockWarn.mock.calls]);

  it('reads the configured secret from Key Vault without logging it', async () => {
    mockGetSecret.mockResolvedValue({ value: 'vault-value' });

    await expect(getKey()).resolves.toBe('vault-value');

    expect(mockSecretClient).toHaveBeenCalledWith(
      'https://vault.example.test/',
      expect.anything(),
    );
    expect(mockGetSecret).toHaveBeenCalledWith('test-secret-name');
    expect(mockDefaultAzureCredential).toHaveBeenCalledTimes(1);
    expect(logText()).toContain('Key Vault');
    expect(logText()).not.toContain('vault-value');
  });

  it('uses ClientSecretCredential when all three credentials are set', async () => {
    process.env.AZURE_TENANT_ID = 'tenant';
    process.env.AZURE_CLIENT_ID = 'client';
    process.env.AZURE_CLIENT_SECRET = 'credential';
    mockGetSecret.mockResolvedValue({ value: 'vault-value' });

    await getKey();

    expect(mockClientSecretCredential).toHaveBeenCalledWith(
      'tenant',
      'client',
      'credential',
    );
    expect(mockDefaultAzureCredential).not.toHaveBeenCalled();
  });

  it('reuses the cached key for concurrent and later calls', async () => {
    mockGetSecret.mockResolvedValue({ value: 'vault-value' });

    await Promise.all([getKey(), getKey()]);
    await expect(getKey()).resolves.toBe('vault-value');

    expect(mockGetSecret).toHaveBeenCalledTimes(1);
  });

  it('uses the env fallback when Key Vault fails, then retries Key Vault', async () => {
    process.env.SABRINA_SUBSCRIPTION_KEY = 'fallback-value';
    mockGetSecret
      .mockRejectedValueOnce(new Error('sensitive azure detail'))
      .mockResolvedValueOnce({ value: 'vault-value' });

    await expect(getKey()).resolves.toBe('fallback-value');
    expect(logText()).toContain('env fallback');
    expect(logText()).not.toContain('fallback-value');
    expect(logText()).not.toContain('sensitive azure detail');

    await expect(getKey()).resolves.toBe('vault-value');
  });

  it.each([undefined, '', '   '])(
    'throws when the vault secret is %p and there is no fallback',
    async (value) => {
      mockGetSecret.mockResolvedValue({ value });
      await expect(getKey()).rejects.toThrow(
        'Sabrina subscription key is unavailable',
      );
    },
  );

  it('throws without calling Azure when neither source is configured', async () => {
    delete process.env.AZURE_KEY_VAULT_URL;

    await expect(getKey()).rejects.toThrow(
      'Sabrina subscription key is unavailable',
    );
    expect(mockSecretClient).not.toHaveBeenCalled();
  });
});
