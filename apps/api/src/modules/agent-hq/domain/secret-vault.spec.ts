import { describe, expect, test } from 'bun:test';

import { createSilentLogger } from '../../../platform/logger/logger';
import { parseOwnerId } from '../../note/domain/note.model';

import {
  AgentHandleConflictError,
  InvalidAgentHandleError,
  normalizeAgentHandle,
} from './agent-hq.model';
import { InMemoryAgentHqRepository } from './agent-hq.repository';
import { AgentHqService } from './agent-hq.service';
import { maskSecret, SecretVault, SecretVaultError } from './secret-vault';

describe('SecretVault (AES-256-GCM)', () => {
  test('encrypts and decrypts round-trip with fresh random IV per call', () => {
    const vault = new SecretVault('unit-test-master-key-32-bytes-long');
    const secret = 'sk-proj-super-secret-value-9876';

    const c1 = vault.encrypt(secret, 'owner-alice');
    const c2 = vault.encrypt(secret, 'owner-alice');

    expect(c1).toStartWith('v1:');
    expect(c2).toStartWith('v1:');
    expect(c1).not.toBe(c2);
    expect(c1).not.toContain(secret);
    expect(vault.decrypt(c1, 'owner-alice')).toBe(secret);
    expect(vault.decrypt(c2, 'owner-alice')).toBe(secret);
  });

  test('rejects tampered ciphertext, auth tag, wrong key, or wrong Owner AAD', () => {
    const vaultA = new SecretVault('master-key-alpha');
    const vaultB = new SecretVault('master-key-beta');
    const encrypted = vaultA.encrypt('sk-live-secret-token', 'owner-alice');

    expect(() => vaultB.decrypt(encrypted, 'owner-alice')).toThrow(SecretVaultError);
    expect(() => vaultA.decrypt(encrypted, 'owner-bob')).toThrow(SecretVaultError);

    const parts = encrypted.split(':');
    const lastPart = parts[3] ?? '';
    const flipped = `${lastPart.startsWith('A') ? 'B' : 'A'}${lastPart.slice(1)}`;
    const tampered = [parts[0], parts[1], parts[2], flipped].join(':');
    expect(() => vaultA.decrypt(tampered, 'owner-alice')).toThrow(SecretVaultError);

    expect(() => vaultA.decrypt('v2:abc:def:ghi')).toThrow(SecretVaultError);
    expect(() => vaultA.decrypt('not-valid')).toThrow(SecretVaultError);
    expect(() => new SecretVault('   ')).toThrow(SecretVaultError);
  });

  test('masks secrets without exposing plaintext', () => {
    expect(maskSecret('sk-1234567890abcd')).toBe('••••abcd');
    expect(maskSecret('tiny')).toBe('••••');
    expect(maskSecret('  ')).toBe('••••');
  });
});

describe('AgentHqService domain rules', () => {
  test('normalizes @handles and rejects invalid handles', () => {
    expect(String(normalizeAgentHandle(' @Lead '))).toBe('lead');
    expect(String(normalizeAgentHandle('sec-ops-2'))).toBe('sec-ops-2');
    expect(() => normalizeAgentHandle('a')).toThrow(InvalidAgentHandleError);
    expect(() => normalizeAgentHandle('1starts-with-num')).toThrow(InvalidAgentHandleError);
    expect(() => normalizeAgentHandle('has spaces')).toThrow(InvalidAgentHandleError);
    expect(() => normalizeAgentHandle('bad_underscore')).toThrow(InvalidAgentHandleError);
  });

  test('auto-seeds idempotently and does not re-seed deleted specialist agents', async () => {
    const repo = new InMemoryAgentHqRepository();
    const vault = new SecretVault('test-key');
    const service = new AgentHqService({
      repo,
      vault,
      defaultLlm: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
      log: createSilentLogger(),
    });
    const alice = parseOwnerId('alice');

    const firstList = await service.listAgents({ ownerId: alice });
    expect(firstList.map((a) => String(a.handle))).toEqual([
      'lead',
      'researcher',
      'builder',
      'reviewer',
    ]);

    const skills = await service.listSkills({ ownerId: alice });
    expect(skills.map((s) => String(s.handle))).toEqual([
      'deep-research',
      'architecture-review',
      'note-synthesizer',
      'incident-triage',
    ]);

    const connectors = await service.listConnectors({ ownerId: alice });
    expect(connectors.map((c) => String(c.connector.slug))).toEqual([
      'c3-workspace',
      'ops-mcp',
      'incident-webhook',
    ]);

    // Deleting a seeded agent must not trigger re-seeding on subsequent reads.
    const reviewer = firstList.find((a) => String(a.handle) === 'reviewer');
    expect(reviewer).toBeDefined();
    if (reviewer) {
      await service.deleteAgent({ ownerId: alice, agentId: reviewer.id });
    }
    const afterDelete = await service.listAgents({ ownerId: alice });
    expect(afterDelete.map((a) => String(a.handle))).toEqual(['lead', 'researcher', 'builder']);

    // Duplicate handle rejected.
    await expect(
      service.createAgent({
        ownerId: alice,
        handle: '@lead',
        name: 'Another Lead',
        role: 'Conflict test',
      }),
    ).rejects.toBeInstanceOf(AgentHandleConflictError);
  });
});
