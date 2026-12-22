import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const CIPHERTEXT_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

export class SecretVaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretVaultError';
  }
}

/**
 * Derives a 32-byte AES-256 key from any configured UTF-8 master secret.
 */
function deriveKey(masterKey: string): Buffer {
  const trimmed = masterKey.trim();
  if (trimmed.length === 0) {
    throw new SecretVaultError('secret vault master key must not be empty');
  }
  return createHash('sha256').update(trimmed, 'utf8').digest();
}

/**
 * Returns a non-reversible masked summary of a secret for UI display.
 * Never returns the full plaintext secret.
 */
export function maskSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 4) {
    return '••••';
  }
  return `••••${trimmed.slice(-4)}`;
}

/**
 * AES-256-GCM authenticated encryption vault for write-only secrets
 * (per-Owner BYOK LLM API keys and Connector authentication headers).
 * Uses a fresh random 12-byte IV per encryption and supports optional AAD
 * (such as Owner ID) to bind ciphertexts to their owning scope.
 */
export class SecretVault {
  private readonly key: Buffer;

  constructor(masterKey: string) {
    this.key = deriveKey(masterKey);
  }

  encrypt(plaintext: string, aad?: string): string {
    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    if (aad !== undefined && aad.length > 0) {
      cipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return [
      CIPHERTEXT_VERSION,
      iv.toString('base64url'),
      authTag.toString('base64url'),
      encrypted.toString('base64url'),
    ].join(':');
  }

  decrypt(encoded: string, aad?: string): string {
    const parts = encoded.split(':');
    if (parts.length !== 4) {
      throw new SecretVaultError('malformed encrypted secret payload');
    }
    const [version, ivPart, tagPart, ciphertextPart] = parts;
    if (
      version !== CIPHERTEXT_VERSION ||
      ivPart === undefined ||
      tagPart === undefined ||
      ciphertextPart === undefined
    ) {
      throw new SecretVaultError('unsupported encrypted secret version');
    }

    const iv = Buffer.from(ivPart, 'base64url');
    const authTag = Buffer.from(tagPart, 'base64url');
    const ciphertext = Buffer.from(ciphertextPart, 'base64url');

    if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new SecretVaultError('invalid encrypted secret envelope');
    }

    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv, {
        authTagLength: AUTH_TAG_LENGTH_BYTES,
      });
      if (aad !== undefined && aad.length > 0) {
        decipher.setAAD(Buffer.from(aad, 'utf8'));
      }
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      throw new SecretVaultError('failed to decrypt secret payload');
    }
  }
}

export const SECRET_VAULT_TOKEN = Symbol('AGENT_HQ_SECRET_VAULT');
