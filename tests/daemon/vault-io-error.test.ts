/**
 * @file vault-io-error.test.ts
 * @description Fase 2 do plano 2026-11-29-correcoes-review-max (B3): falha de E/S nos cofres não pode
 * sobrescrever o estado (credenciais do Ajudante, listas, relógio). Somente-leitura até as 3 leituras voltarem.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacOSPlatformEnforcer } from '../../src/enforcers/platform-enforcer.js';
import { TripleStateStore, VaultUnavailableError } from '../../src/storage/state-store.js';
import { MonBlockDaemon } from '../../src/daemon/monblockd.js';

const freshTestCredential = (): string => 'Aa1#' + crypto.randomBytes(12).toString('base64url');

describe('B3: cofres em falha de E/S', () => {
  let tmpDir: string;
  let vaultPaths: string[];
  let store: TripleStateStore;
  /** Caminhos de cofre que vão falhar na leitura, com o código de erro. */
  const failing = new Map<string, string>();
  const realRead = fs.readFileSync;

  const snapshot = () => vaultPaths.map((p) => (fs.existsSync(p) ? realRead(p, 'utf8') : null));

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-b3-'));
    vaultPaths = ['a.json', 'b.json', 'c.seal'].map((f) => path.join(tmpDir, f));
    store = new TripleStateStore({ primaryPath: vaultPaths[0], keychainPath: vaultPaths[1], sealPath: vaultPaths[2], integrityKey: 'b3-key' });
    failing.clear();
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      const code = typeof p === 'string' ? failing.get(p) : undefined;
      if (code) throw Object.assign(new Error(`${code}: simulado`), { code });
      return (realRead as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readFileSync);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('TripleStateStore', () => {
    it('EBUSY nos 3 cofres: ioError, somente-leitura e nada é gravado (nem save, nem cura)', () => {
      // Arrange
      store.loadAndReconcile(); // inicialização limpa grava os 3
      const before = snapshot();
      for (const p of vaultPaths) failing.set(p, 'EBUSY');

      // Act
      const res = store.loadAndReconcile();

      // Assert
      expect(res.ioError).toBe(true);
      expect(store.isReadOnly()).toBe(true);
      expect(() => store.save(res.state)).toThrow(VaultUnavailableError);
      expect(() => store.writeTombstone({ pairedAtMs: 1 })).toThrow(VaultUnavailableError);
      expect(() => store.clearTombstone()).toThrow(VaultUnavailableError);
      expect(snapshot()).toEqual(before);
    });

    it('2 de 3 com EBUSY e 1 válido: não cura (não regrava o válido por cima dos outros)', () => {
      store.loadAndReconcile();
      const before = snapshot();
      failing.set(vaultPaths[0], 'EBUSY');
      failing.set(vaultPaths[1], 'EBUSY');

      const res = store.loadAndReconcile();

      expect(res.ioError).toBe(true);
      expect(snapshot()).toEqual(before);
    });

    it('EACCES com o arquivo existente é erro de E/S, não "cofre inexistente"', () => {
      store.loadAndReconcile();
      for (const p of vaultPaths) failing.set(p, 'EACCES');
      const res = store.loadAndReconcile();
      expect(res.ioError).toBe(true);
    });

    it('as leituras voltam: sai do somente-leitura', () => {
      store.loadAndReconcile();
      for (const p of vaultPaths) failing.set(p, 'EBUSY');
      store.loadAndReconcile();
      failing.clear();
      const res = store.loadAndReconcile();
      expect(res.ioError).toBeFalsy();
      expect(store.isReadOnly()).toBe(false);
      expect(() => store.save(res.state)).not.toThrow();
    });
  });

  describe('MonBlockDaemon', () => {
    const makeDaemon = () => {
      const hostsPath = path.join(tmpDir, 'hosts');
      if (!fs.existsSync(hostsPath)) fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
      const enforcer = new MacOSPlatformEnforcer({
        hostsPath,
        chromiumPlistPaths: [path.join(tmpDir, 'chrome.plist')],
        firefoxPlistPath: path.join(tmpDir, 'firefox.plist'),
        commandExecutor: async () => {},
      });
      return { daemon: new MonBlockDaemon({ store, enforcer, nowFn: () => 1_700_000_000_000 }), hostsPath };
    };

    const setup = async () => {
      const { daemon, hostsPath } = makeDaemon();
      await daemon.handleCommand({ type: 'PAIR_PARTNER', password: freshTestCredential(), hmacSecret: 'b3-hmac' });
      await daemon.handleCommand({
        type: 'MUTATE_RULES',
        rules: { enabledCategories: ['adult'], blockedDomains: ['minha-regra.com'], allowlistDomains: [], keywords: ['roleta'], lockIncognito: true },
      });
      return { daemon, hostsPath };
    };

    it('EBUSY nos 3 durante o tick: nada gravado, credenciais e listas intactas quando voltam', async () => {
      // Arrange
      const { daemon } = await setup();
      const before = snapshot();
      for (const p of vaultPaths) failing.set(p, 'EBUSY');

      // Act
      await daemon.tick();
      const mutate = await daemon.handleCommand({
        type: 'MUTATE_RULES',
        rules: { enabledCategories: ['adult', 'gambling'], blockedDomains: ['minha-regra.com'], allowlistDomains: [], keywords: ['roleta'], lockIncognito: true },
      });
      const degradedState = await daemon.handleCommand({ type: 'GET_STATE' });

      // Assert: nenhuma escrita, comando que grava → 503, estado informa "degraded".
      expect(snapshot()).toEqual(before);
      expect(mutate.status).toBe(503);
      expect(degradedState.status === 200 && 'state' in degradedState && degradedState.state.degraded).toBe(true);

      // As leituras voltam: tudo intacto.
      failing.clear();
      const after = await daemon.handleCommand({ type: 'GET_STATE' });
      if (after.status !== 200 || !('state' in after)) throw new Error('GET_STATE falhou');
      expect(after.state.paired).toBe(true);
      expect(after.state.degraded).toBeFalsy();
      expect(after.state.rules.blockedDomains).toContain('minha-regra.com');
      expect(after.state.rules.keywords).toContain('roleta');
    });

    it('no somente-leitura o hosts segue com as regras da pessoa (último estado bom + fail-closed)', async () => {
      const { daemon, hostsPath } = await setup();
      for (const p of vaultPaths) failing.set(p, 'EBUSY');
      fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8'); // alguém limpou o hosts

      await daemon.tick();

      const hosts = realRead(hostsPath, 'utf8');
      expect(hosts).toContain('0.0.0.0 minha-regra.com');
      expect(hosts).toContain('0.0.0.0 pornhub.com');
    });

    it('rate limit vale no somente-leitura (contador em memória): a 6ª senha errada é 429', async () => {
      const { daemon } = await setup();
      for (const p of vaultPaths) failing.set(p, 'EBUSY');
      const relax = { enabledCategories: [], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false };

      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        statuses.push((await daemon.handleCommand({ type: 'MUTATE_RULES', rules: relax, partnerPassword: freshTestCredential() } as never)).status);
      }

      expect(statuses[5]).toBe(429);
      expect(statuses.slice(0, 5).every((s) => s === 403 || s === 503)).toBe(true);
    });
  });
});
