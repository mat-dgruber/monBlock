/**
 * @file mutate-rules-input.test.ts
 * @description Fase 1 do plano 2026-11-29-correcoes-review-max (B1): entrada do MUTATE_RULES validada e
 * normalizada na fronteira, antes da catraca e antes de gravar; rate limit da senha do Ajudante.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MacOSPlatformEnforcer } from '../../src/enforcers/platform-enforcer.js';
import { TripleStateStore } from '../../src/storage/state-store.js';
import { MonBlockDaemon } from '../../src/daemon/monblockd.js';
import { carriesSecret } from '../../src/main/daemon-client.js';

const freshTestCredential = (): string => 'Aa1#' + crypto.randomBytes(12).toString('base64url');

describe('MUTATE_RULES: entrada validada e normalizada (B1)', () => {
  let tmpDir: string;
  let store: TripleStateStore;
  let daemon: MonBlockDaemon;
  const now = 1_700_000_000_000;

  const makeDaemon = () => {
    const enforcer = new MacOSPlatformEnforcer({
      hostsPath: path.join(tmpDir, 'hosts'),
      chromiumPlistPaths: [path.join(tmpDir, 'chrome.plist')],
      firefoxPlistPath: path.join(tmpDir, 'firefox.plist'),
      commandExecutor: async () => {},
    });
    return new MonBlockDaemon({ store, enforcer, nowFn: () => now });
  };

  const rules = (over: Record<string, unknown> = {}) => ({
    enabledCategories: ['adult'],
    blockedDomains: [],
    allowlistDomains: [],
    keywords: [],
    lockIncognito: true,
    ...over,
  });

  const currentRules = async () => {
    const res = await daemon.handleCommand({ type: 'GET_STATE' });
    if (res.status !== 200 || !('state' in res)) throw new Error('GET_STATE falhou');
    return res.state.rules;
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-b1-'));
    fs.writeFileSync(path.join(tmpDir, 'hosts'), '127.0.0.1 localhost\n', 'utf8');
    store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'vault-a.json'),
      keychainPath: path.join(tmpDir, 'vault-b.json'),
      sealPath: path.join(tmpDir, 'vault-c.seal'),
      integrityKey: 'b1-test-integrity-key',
    });
    daemon = makeDaemon();
  });

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it.each([[['ADULT']], [[' adult']], [['Adult', 'adult']]])(
    'categoria em outra caixa ou com espaço (%j) sem o Ajudante não desativa "adult": grava normalizado',
    async (cats) => {
      // Act
      const res = await daemon.handleCommand({ type: 'MUTATE_RULES', rules: rules({ enabledCategories: cats }) as never });

      // Assert
      expect(res.status).toBe(200);
      expect((await currentRules()).enabledCategories).toEqual(['adult']);
      expect(fs.readFileSync(path.join(tmpDir, 'hosts'), 'utf8')).toContain('0.0.0.0 pornhub.com');
    }
  );

  it('categorias novas em outra caixa entram normalizadas', async () => {
    const res = await daemon.handleCommand({ type: 'MUTATE_RULES', rules: rules({ enabledCategories: [' adult', 'GAMBLING'] }) as never });
    expect(res.status).toBe(200);
    expect((await currentRules()).enabledCategories).toEqual(['adult', 'gambling']);
  });

  it.each([
    ['enabledCategories como string', { rules: rules({ enabledCategories: 'adult' }) }],
    ['enabledCategories com número', { rules: rules({ enabledCategories: [1] }) }],
    ['keywords ausente', { rules: { enabledCategories: ['adult'], blockedDomains: [], allowlistDomains: [], lockIncognito: true } }],
    ['lockIncognito como texto', { rules: rules({ lockIncognito: 'no' }) }],
    ['rules ausente', {}],
  ])('%s → 400, sem 500 e sem gravar', async (_label, partial) => {
    // Arrange
    const before = await currentRules();

    // Act
    const res = await daemon.handleCommand({ type: 'MUTATE_RULES', ...(partial as object) } as never);

    // Assert
    expect(res.status).toBe(400);
    expect(await currentRules()).toEqual(before);
  });

  it('id de categoria desconhecido e novo → 400', async () => {
    const res = await daemon.handleCommand({ type: 'MUTATE_RULES', rules: rules({ enabledCategories: ['adult', 'inexistente'] }) as never });
    expect(res.status).toBe(400);
  });

  it('id desconhecido já presente no estado (lista removida numa atualização) é tolerado', async () => {
    // Arrange: estado gravado com uma categoria que não existe mais.
    const { state } = store.loadAndReconcile();
    store.save({ ...state, rules: { ...state.rules, enabledCategories: ['adult', 'categoria-antiga'] } });
    daemon = makeDaemon();

    // Act
    const res = await daemon.handleCommand({
      type: 'MUTATE_RULES',
      rules: rules({ enabledCategories: ['adult', 'categoria-antiga', 'gambling'] }) as never,
    });

    // Assert
    expect(res.status).toBe(200);
  });

  it('keywords gravadas normalizadas (trim + minúsculas, sem duplicadas)', async () => {
    const res = await daemon.handleCommand({ type: 'MUTATE_RULES', rules: rules({ keywords: [' Roleta ', 'roleta', 'CASSINO'] }) as never });
    expect(res.status).toBe(200);
    expect((await currentRules()).keywords).toEqual(['roleta', 'cassino']);
  });

  it('migração no boot: estado gravado com "ADULT" e keyword em maiúsculas volta normalizado e é regravado', async () => {
    // Arrange: estado afetado pelo bug, gravado antes da correção.
    const { state } = store.loadAndReconcile();
    store.save({ ...state, rules: { ...state.rules, enabledCategories: ['ADULT', ' Gambling'], keywords: [' Roleta'] } });

    // Act: um daemon novo sobe e lê o estado.
    daemon = makeDaemon();
    const r = await currentRules();

    // Assert
    expect(r.enabledCategories).toEqual(['adult', 'gambling']);
    expect(r.keywords).toEqual(['roleta']);
    expect(store.loadAndReconcile().state.rules.enabledCategories).toEqual(['adult', 'gambling']);
  });
});

describe('Rate limit da senha do Ajudante no MUTATE_RULES', () => {
  it('5 tentativas com partnerPassword errada para afrouxar → a 6ª é 429', async () => {
    // Arrange
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-rl-'));
    fs.writeFileSync(path.join(tmpDir, 'hosts'), '127.0.0.1 localhost\n', 'utf8');
    const store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'a.json'),
      keychainPath: path.join(tmpDir, 'b.json'),
      sealPath: path.join(tmpDir, 'c.seal'),
      integrityKey: 'rl-test-integrity-key',
    });
    const enforcer = new MacOSPlatformEnforcer({
      hostsPath: path.join(tmpDir, 'hosts'),
      chromiumPlistPaths: [path.join(tmpDir, 'chrome.plist')],
      firefoxPlistPath: path.join(tmpDir, 'firefox.plist'),
      commandExecutor: async () => {},
    });
    const daemon = new MonBlockDaemon({ store, enforcer, nowFn: () => 1_700_000_000_000 });
    await daemon.handleCommand({ type: 'PAIR_PARTNER', password: freshTestCredential(), hmacSecret: 'rl-hmac' });
    const relax = { enabledCategories: [], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false };

    // Act
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await daemon.handleCommand({ type: 'MUTATE_RULES', rules: relax, partnerPassword: freshTestCredential() } as never);
      statuses.push(res.status);
    }

    // Assert
    expect(statuses.slice(0, 5)).toEqual([403, 403, 403, 403, 403]);
    expect(statuses[5]).toBe(429);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('o cliente trata MUTATE_RULES com partnerPassword como comando com segredo (verificação do servidor)', () => {
    expect(carriesSecret({ type: 'MUTATE_RULES', rules: {}, partnerPassword: 'x' } as never)).toBe(true);
  });
});
