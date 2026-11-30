import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateChallengeToken } from '../../src/domain/partner-guard.js';
import { MacOSPlatformEnforcer } from '../../src/enforcers/platform-enforcer.js';
import { TripleStateStore } from '../../src/storage/state-store.js';
import { MonBlockDaemon, resolveGrantTarget } from '../../src/daemon/monblockd.js';

// Fase 4 do plano de correções do review max (2026-11-29).
const freshTestCredential = (): string => 'Aa1#' + crypto.randomBytes(12).toString('base64url');

describe('resolveGrantTarget (fase 4.1)', () => {
  it.each([undefined, '', '   ', '*', ' * ', '*.instagram.com', 'nao e dominio'])('recusa %j', (raw) => {
    expect(resolveGrantTarget(raw)).toBeNull();
  });

  it('normaliza um domínio específico', () => {
    expect(resolveGrantTarget(' https://WWW.Instagram.com/p/1 ')).toBe('instagram.com');
  });
});

describe('MonBlockDaemon: liberações e dados do Ajudante (fase 4)', () => {
  let tmpDir: string;
  let daemon: MonBlockDaemon;
  let secret: string;
  let recoveryCodes: string[];

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-f4-'));
    const hostsPath = path.join(tmpDir, 'hosts');
    fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
    const store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'vault-a.json'),
      keychainPath: path.join(tmpDir, 'vault-b.json'),
      sealPath: path.join(tmpDir, 'vault-c.seal'),
      integrityKey: 'f4-test-integrity-key',
    });
    const enforcer = new MacOSPlatformEnforcer({
      hostsPath,
      chromiumPlistPaths: [path.join(tmpDir, 'chrome.plist')],
      firefoxPlistPath: path.join(tmpDir, 'firefox.plist'),
      commandExecutor: async () => {},
    });
    daemon = new MonBlockDaemon({ store, enforcer, nowFn: () => 1_700_000_000_000 });
    secret = crypto.randomBytes(16).toString('hex');
    const pair = await daemon.handleCommand({
      type: 'PAIR_PARTNER',
      password: freshTestCredential(),
      hmacSecret: secret,
      telegramChatId: '987654321',
    });
    recoveryCodes = pair.status === 200 && 'recoveryCodes' in pair ? pair.recoveryCodes : [];
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it.each([undefined, '*'])('token offline com alvo %j é recusado e o token NÃO é consumido', async (target) => {
    // Arrange
    const challengeCode = 'MB-F4A1';
    const token = generateChallengeToken(secret, challengeCode, '60m');

    // Act
    const refused = await daemon.handleCommand({ type: 'VERIFY_OFFLINE_TOKEN', challengeCode, token, target });
    const accepted = await daemon.handleCommand({ type: 'VERIFY_OFFLINE_TOKEN', challengeCode, token, target: 'instagram.com' });

    // Assert
    expect(refused.status).toBe(400);
    expect(accepted.status).toBe(200);
    expect(accepted.status === 200 && 'grant' in accepted && accepted.grant.target).toBe('instagram.com');
  });

  it.each([undefined, '*', ''])('código de emergência com alvo %j é recusado e o código NÃO é consumido', async (target) => {
    // Act
    const refused = await daemon.handleCommand({ type: 'VERIFY_RECOVERY_CODE', code: recoveryCodes[0]!, target });
    const accepted = await daemon.handleCommand({ type: 'VERIFY_RECOVERY_CODE', code: recoveryCodes[0]!, target: 'youtube.com' });

    // Assert
    expect(refused.status).toBe(400);
    expect(accepted.status).toBe(200);
    expect(accepted.status === 200 && 'remainingCodes' in accepted && accepted.remainingCodes).toBe(4);
  });

  it('nenhuma liberação vira curinga no estado', async () => {
    // Arrange
    const token = generateChallengeToken(secret, 'MB-F4B2', '15m');
    await daemon.handleCommand({ type: 'VERIFY_OFFLINE_TOKEN', challengeCode: 'MB-F4B2', token, target: '*' });
    await daemon.handleCommand({ type: 'VERIFY_RECOVERY_CODE', code: recoveryCodes[1]!, target: '*' });

    // Act
    const res = await daemon.handleCommand({ type: 'GET_STATE' });

    // Assert
    expect(res.status === 200 && 'state' in res && res.state.temporaryGrants).toEqual([]);
  });

  it('CHECK_PAIRING_STATUS mascara o chatId do Ajudante', async () => {
    // Act
    const res = await daemon.handleCommand({ type: 'CHECK_PAIRING_STATUS' });

    // Assert
    expect(res.status).toBe(200);
    expect(JSON.stringify(res)).not.toContain('987654321');
    expect('telegramChatId' in res && res.telegramChatId).toBe('*****4321');
  });
});
