import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MacOSPlatformEnforcer } from '../../src/enforcers/platform-enforcer.js';
import { TripleStateStore } from '../../src/storage/state-store.js';
import { MonBlockDaemon, type DaemonCommand } from '../../src/daemon/monblockd.js';
import { TrustedClock } from '../../src/daemon/trusted-clock.js';

// Spec 2026-12-10-troca-de-ajudante: espera com motivo (swap | uninstall).
const freshTestCredential = (): string => 'Aa1#' + crypto.randomBytes(12).toString('base64url');
const H = 3600_000;

describe('Troca de Ajudante: motivo da espera (Task 1)', () => {
  let tmpDir: string;
  let store: TripleStateStore;
  let daemon: MonBlockDaemon;
  let password: string;
  const t = { wall: 1_700_000_000_000, mono: 0 };

  function buildDaemon(): MonBlockDaemon {
    const hostsPath = path.join(tmpDir, 'hosts');
    if (!fs.existsSync(hostsPath)) fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
    const enforcer = new MacOSPlatformEnforcer({
      hostsPath,
      chromiumPlistPaths: [path.join(tmpDir, 'chrome.plist')],
      firefoxPlistPath: path.join(tmpDir, 'org.mozilla.firefox.plist'),
      commandExecutor: async () => undefined,
    });
    const clock = new TrustedClock({ wallNow: () => t.wall, monoNowMs: () => t.mono });
    return new MonBlockDaemon({ store, enforcer, clock });
  }

  async function pair(d: MonBlockDaemon): Promise<void> {
    const res = await d.handleCommand({ type: 'PAIR_PARTNER', password, hmacSecret: 's', telegramChatId: '111' });
    expect(res.status).toBe(200);
  }

  const trigger = (purpose?: 'swap' | 'uninstall') =>
    daemon.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN', ...(purpose ? { purpose } : {}) } as DaemonCommand);

  async function cooldownOf(d: MonBlockDaemon): Promise<{ startedAtMs: number | null; purpose?: string | null }> {
    const res = await d.handleCommand({ type: 'GET_STATE' });
    if (!('state' in res)) throw new Error('sem estado');
    return (res.state as unknown as { cooldown: { startedAtMs: number | null; purpose?: string | null } }).cooldown;
  }

  beforeEach(async () => {
    t.wall = 1_700_000_000_000;
    t.mono = 0;
    password = freshTestCredential();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-swap-'));
    store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'a.json'),
      keychainPath: path.join(tmpDir, 'b.json'),
      sealPath: path.join(tmpDir, 'c.seal'),
      integrityKey: 'swap-test-key',
    });
    daemon = buildDaemon();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('swap concluída libera parear sem senha e não libera desinstalar', async () => {
    // Arrange
    await pair(daemon);
    expect((await trigger('swap')).status).toBe(200);
    t.mono += 72 * H;

    // Act
    const pairing = await daemon.handleCommand({ type: 'INITIATE_PAIRING', partnerName: 'Bia', telegramChatId: '222' });
    const uninstall = await daemon.handleCommand({ type: 'UNINSTALL_AUTHORIZED' } as DaemonCommand);

    // Assert
    expect(pairing.status).toBe(200);
    expect(uninstall.status).toBe(403);
  });

  it('swap com 71h59 ainda exige a senha do Ajudante atual', async () => {
    await pair(daemon);
    await trigger('swap');
    t.mono += 72 * H - 60_000;

    const pairing = await daemon.handleCommand({ type: 'INITIATE_PAIRING', partnerName: 'Bia', telegramChatId: '222' });

    expect(pairing.status).toBe(403);
  });

  it('uninstall concluída libera desinstalar e não libera parear sem senha', async () => {
    await pair(daemon);
    await trigger('uninstall');
    t.mono += 72 * H;

    const pairing = await daemon.handleCommand({ type: 'INITIATE_PAIRING', partnerName: 'Bia', telegramChatId: '222' });
    const uninstall = await daemon.handleCommand({ type: 'UNINSTALL_AUTHORIZED' } as DaemonCommand);

    expect(pairing.status).toBe(403);
    expect(uninstall.status).toBe(200);
  });

  it('swap concluída não afrouxa a catraca', async () => {
    await pair(daemon);
    await trigger('swap');
    t.mono += 72 * H;

    const res = await daemon.handleCommand({
      type: 'MUTATE_RULES',
      rules: { enabledCategories: [], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false },
    });

    expect(res.status).toBe(403);
  });

  it('PAIR_PARTNER sem a senha atual continua 403 mesmo com swap concluída', async () => {
    await pair(daemon);
    await trigger('swap');
    t.mono += 72 * H;

    const res = await daemon.handleCommand({ type: 'PAIR_PARTNER', password: freshTestCredential(), telegramChatId: '222' });

    expect(res.status).toBe(403);
  });

  it.each([
    ['uninstall', 'swap'],
    ['swap', 'uninstall'],
  ] as const)('com espera %s ativa, pedir %s dá 409', async (first, second) => {
    await pair(daemon);
    await trigger(first);

    const res = await trigger(second);

    expect(res.status).toBe(409);
  });

  it('pedir a mesma espera de novo é idempotente', async () => {
    await pair(daemon);
    const a = await trigger('uninstall');
    t.mono += H;
    const b = await trigger('uninstall');

    expect(b.status).toBe(200);
    expect('startedAtMs' in b && b.startedAtMs).toBe('startedAtMs' in a && a.startedAtMs);
  });

  it('swap sem Ajudante pareado dá 400', async () => {
    const res = await trigger('swap');

    expect(res.status).toBe(400);
  });

  it('motivo inválido é recusado com 400', async () => {
    await pair(daemon);

    const res = await daemon.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN', purpose: 'x' } as unknown as DaemonCommand);

    expect(res.status).toBe(400);
  });

  it('cancelar zera a espera; cancelar sem espera não muda nada', async () => {
    await pair(daemon);
    await trigger('swap');

    const cancelled = await daemon.handleCommand({ type: 'CANCEL_EMERGENCY_COOLDOWN' } as DaemonCommand);
    const again = await daemon.handleCommand({ type: 'CANCEL_EMERGENCY_COOLDOWN' } as DaemonCommand);

    expect(cancelled).toMatchObject({ status: 200, cancelled: true });
    expect(again).toMatchObject({ status: 200, cancelled: false });
    expect(await cooldownOf(daemon)).toMatchObject({ startedAtMs: null, purpose: null });
  });

  it('estado da 0.13.0 (sem purpose) vale como uninstall', async () => {
    // Arrange: regrava a espera no formato antigo (o daemon relê os cofres a cada comando)
    await pair(daemon);
    await trigger('uninstall');
    const saved = store.loadAndReconcile().state;
    store.save({ ...saved, cooldown: { startedAtMs: saved.cooldown.startedAtMs } });
    expect(store.loadAndReconcile().state.cooldown).not.toHaveProperty('purpose');
    t.mono += 72 * H;

    // Act
    const pairing = await daemon.handleCommand({ type: 'INITIATE_PAIRING', partnerName: 'Bia', telegramChatId: '222' });
    const uninstall = await daemon.handleCommand({ type: 'UNINSTALL_AUTHORIZED' } as DaemonCommand);

    // Assert
    expect(pairing.status).toBe(403);
    expect(uninstall.status).toBe(200);
  });

  it('troca concluída zera a espera e um novo pareamento volta a exigir senha', async () => {
    await pair(daemon);
    await trigger('swap');
    t.mono += 72 * H;

    const swapped = await daemon.handleCommand({
      type: 'PAIR_PARTNER',
      password: freshTestCredential(),
      telegramChatId: '222',
      currentPartnerPassword: password,
    });
    const nextTry = await daemon.handleCommand({ type: 'INITIATE_PAIRING', partnerName: 'Caio', telegramChatId: '333' });

    expect(swapped.status).toBe(200);
    expect(await cooldownOf(daemon)).toMatchObject({ startedAtMs: null, purpose: null });
    expect(nextTry.status).toBe(403);
  });
});
