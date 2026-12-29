import {
  ClientSecretCredential,
  DefaultAzureCredential,
  type TokenCredential,
} from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import { Logger } from '@nestjs/common';

const logger = new Logger('SabrinaSubscriptionKey');

/** Key Vault result, kept for the process lifetime. Holds the in-flight read so concurrent callers share it. */
let cachedKey: Promise<string> | null = null;

function env(name: string): string {
  return process.env[name]?.trim() ?? '';
}

function azureCredential(): TokenCredential {
  const tenantId = env('AZURE_TENANT_ID');
  const clientId = env('AZURE_CLIENT_ID');
  const clientSecret = env('AZURE_CLIENT_SECRET');
  if (tenantId && clientId && clientSecret) {
    return new ClientSecretCredential(tenantId, clientId, clientSecret);
  }
  return new DefaultAzureCredential();
}

async function readFromKeyVault(): Promise<string> {
  const vaultUrl = env('AZURE_KEY_VAULT_URL');
  const secretName = env('AZURE_KEY_VAULT_APIM_SECRET_NAME');
  if (!vaultUrl || !secretName) {
    throw new Error(
      'AZURE_KEY_VAULT_URL and AZURE_KEY_VAULT_APIM_SECRET_NAME are not both set',
    );
  }
  const client = new SecretClient(vaultUrl, azureCredential());
  const key = (await client.getSecret(secretName)).value?.trim();
  if (!key) throw new Error('Key Vault secret is empty');
  logger.log('Sabrina subscription key loaded from Key Vault');
  return key;
}

/**
 * APIM key for Sabrina's `Ocp-Apim-Subscription-Key` header.
 * Falls back to SABRINA_SUBSCRIPTION_KEY when Key Vault is unavailable. The fallback
 * and failures are not cached, so the next request tries Key Vault again.
 */
export async function getSabrinaSubscriptionKey(): Promise<string> {
  cachedKey ??= readFromKeyVault();
  const pending = cachedKey;
  try {
    return await pending;
  } catch (error) {
    if (cachedKey === pending) cachedKey = null;

    // Azure error messages can include tenant/client details, so only the error type is reported.
    const reason = error instanceof Error ? error.name : 'unknown error';
    const fallback = env('SABRINA_SUBSCRIPTION_KEY');
    if (fallback) {
      logger.warn(
        `Key Vault unavailable (${reason}); Sabrina subscription key loaded from env fallback`,
      );
      return fallback;
    }
    throw new Error(
      `Sabrina subscription key is unavailable: Key Vault read failed (${reason}) and SABRINA_SUBSCRIPTION_KEY is not set. ` +
        'Check AZURE_KEY_VAULT_URL, AZURE_KEY_VAULT_APIM_SECRET_NAME and the Azure credentials.',
    );
  }
}
