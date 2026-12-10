import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MacOSPlatformEnforcer } from '../../src/enforcers/platform-enforcer.js';
import { TripleStateStore } from '../../src/storage/state-store.js';
import { MonBlockDaemon, type DaemonCommand } from '../../src/daemon/monblockd.js';
import { TrustedClock } from '../../src/daemon/trusted-clock.js';
import type { TelegramTransportAdapter, TelegramTransportRequest, TelegramUpdate } from '../../src/daemon/telegram-client.js';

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

describe('Troca de Ajudante: avisos e despedida (Task 2)', () => {
  let tmpDir: string;
  let store: TripleStateStore;
  let sent: Array<{ text: string; chatId?: string }>;
  let failFor: string | null;
  let password: string;
  const t = { wall: 1_700_000_000_000, mono: 0 };

  function build(): MonBlockDaemon {
    const hostsPath = path.join(tmpDir, 'hosts');
    if (!fs.existsSync(hostsPath)) fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
    const enforcer = new MacOSPlatformEnforcer({
      hostsPath,
      firefoxPlistPath: path.join(tmpDir, 'ff.plist'),
      commandExecutor: async () => undefined,
    });
    const clock = new TrustedClock({ wallNow: () => t.wall, monoNowMs: () => t.mono });
    const telegramClient = {
      sendAlert: async (text: string, chatId?: string) => {
        if (failFor !== null && chatId === failFor) throw new Error('rede caiu');
        sent.push({ text, chatId });
        return { ok: true };
      },
      ping: async () => ({ ok: true }),
    } as any;
    return new MonBlockDaemon({ store, enforcer, clock, telegramClient });
  }

  async function paired(): Promise<MonBlockDaemon> {
    const d = build();
    const res = await d.handleCommand({ type: 'PAIR_PARTNER', password, hmacSecret: 's', telegramChatId: '111' });
    expect(res.status).toBe(200);
    await d.tick();
    sent = [];
    return d;
  }

  const texts = () => sent.map((s) => s.text);

  beforeEach(() => {
    t.wall = 1_700_000_000_000;
    t.mono = 0;
    sent = [];
    failFor = null;
    password = freshTestCredential();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-swap-alert-'));
    store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'a.json'),
      keychainPath: path.join(tmpDir, 'b.json'),
      sealPath: path.join(tmpDir, 'c.seal'),
      integrityKey: 'swap-alert-key',
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('o aviso da espera de troca cita a troca de Ajudante', async () => {
    const d = await paired();

    await d.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN', purpose: 'swap' } as DaemonCommand);
    await d.tick();

    const alert = texts().find((x) => /72 h/.test(x));
    expect(alert).toMatch(/trocar de Ajudante/);
    expect(alert).not.toMatch(/desinstalar/);
  });

  it('o aviso da espera de desinstalar mantém o texto de desinstalação', async () => {
    const d = await paired();

    await d.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN' });
    await d.tick();

    expect(texts().find((x) => /72 h/.test(x))).toMatch(/desinstalar/);
  });

  it('cancelar a espera avisa o Ajudante', async () => {
    const d = await paired();
    await d.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN', purpose: 'swap' } as DaemonCommand);

    await d.handleCommand({ type: 'CANCEL_EMERGENCY_COOLDOWN' } as DaemonCommand);

    const cancelNotice = sent.find((s) => /foi cancelada/.test(s.text));
    expect(cancelNotice?.chatId).toBe('111');
    expect(cancelNotice?.text).toMatch(/trocar de Ajudante/);
  });

  it('a troca avisa o Ajudante antigo que ele deixou de ser o Ajudante', async () => {
    const d = await paired();

    const res = await d.handleCommand({
      type: 'PAIR_PARTNER',
      password: freshTestCredential(),
      telegramChatId: '222',
      currentPartnerPassword: password,
    });

    expect(res.status).toBe(200);
    expect(sent).toContainEqual({ text: 'Você deixou de ser o Ajudante no monBlock.', chatId: '111' });
  });

  it('a despedida que falha não desfaz a troca', async () => {
    const d = await paired();
    failFor = '111';

    const res = await d.handleCommand({
      type: 'PAIR_PARTNER',
      password: freshTestCredential(),
      telegramChatId: '222',
      currentPartnerPassword: password,
    });
    const state = await d.handleCommand({ type: 'GET_STATE' });

    expect(res.status).toBe(200);
    expect('state' in state && state.state.paired).toBe(true);
  });

  it('re-parear o mesmo chat não manda despedida', async () => {
    const d = await paired();

    await d.handleCommand({
      type: 'PAIR_PARTNER',
      password: freshTestCredential(),
      telegramChatId: '111',
      currentPartnerPassword: password,
    });

    expect(texts()).not.toContain('Você deixou de ser o Ajudante no monBlock.');
  });
});

describe('Troca de Ajudante: /sair (Task 3)', () => {
  const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  let tmpDir: string;
  let store: TripleStateStore;
  const sent: TelegramTransportRequest[] = [];
  let inbox: TelegramUpdate[] = [];
  let partnerPassword = '';
  let oldRecoveryCodes: string[] = [];
  const t = { wall: 1_700_000_000_000, mono: 0 };

  const transport: TelegramTransportAdapter = {
    send: async (req) => {
      sent.push(req);
      if (req.endpointUrl.endsWith('/getMe')) return { ok: true, status: 200, body: { ok: true, result: { username: 'foco_bot' } } };
      if (req.endpointUrl.endsWith('/getUpdates')) {
        const result = inbox;
        inbox = [];
        return { ok: true, status: 200, body: { ok: true, result } };
      }
      return { ok: true, status: 200, body: { ok: true, result: [] } };
    },
  };

  const msg = (id: number, chatId: number, text: string): TelegramUpdate => ({
    update_id: id,
    message: { message_id: id, chat: { id: chatId, type: 'private' }, from: { id: chatId }, text },
  });

  const replies = () =>
    sent
      .filter((r) => r.endpointUrl.endsWith('/sendMessage'))
      .map((r) => String((r.payload as { text?: unknown }).text ?? ''));

  async function pairedWithBot(): Promise<MonBlockDaemon> {
    const hostsPath = path.join(tmpDir, 'hosts');
    fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
    const d = new MonBlockDaemon({
      store,
      enforcer: new MacOSPlatformEnforcer({ hostsPath, commandExecutor: async () => undefined }),
      clock: new TrustedClock({ wallNow: () => t.wall, monoNowMs: () => t.mono }),
      telegramTransport: transport,
    });
    expect((await d.handleCommand({ type: 'SET_BOT_TOKEN', token: TOKEN })).status).toBe(200);
    partnerPassword = freshTestCredential();
    const res = await d.handleCommand({ type: 'PAIR_PARTNER', password: partnerPassword, telegramChatId: '42' });
    expect(res.status).toBe(200);
    oldRecoveryCodes = 'recoveryCodes' in res ? (res.recoveryCodes as string[]) : [];
    await d.handleCommand({
      type: 'MUTATE_RULES',
      rules: { enabledCategories: ['adult'], blockedDomains: ['tiktok.com'], allowlistDomains: [], keywords: [], lockIncognito: true },
    });
    sent.length = 0;
    return d;
  }

  async function stateOf(d: MonBlockDaemon) {
    const res = await d.handleCommand({ type: 'GET_STATE' });
    if (!('state' in res)) throw new Error('sem estado');
    return res.state as unknown as {
      paired: boolean;
      rules: { blockedDomains: string[] };
      cooldown: { startedAtMs: number | null };
    };
  }

  beforeEach(() => {
    t.wall = 1_700_000_000_000;
    t.mono = 0;
    sent.length = 0;
    inbox = [];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-sair-'));
    store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'a.json'),
      keychainPath: path.join(tmpDir, 'b.json'),
      sealPath: path.join(tmpDir, 'c.seal'),
      integrityKey: 'sair-test-key',
    });
  });

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('/sair pede confirmação e não muda nada', async () => {
    const d = await pairedWithBot();

    await d.handleTelegramUpdate(msg(1, 42, '/sair'));

    expect((await stateOf(d)).paired).toBe(true);
    expect(replies().some((x) => x.includes('/sair confirmar'))).toBe(true);
  });

  it('/sair confirmar em até 10 min remove o Ajudante e mantém as regras travadas', async () => {
    // Arrange
    const d = await pairedWithBot();
    const before = (await stateOf(d)).rules;
    await d.handleTelegramUpdate(msg(1, 42, '/sair'));
    t.mono += 9 * 60_000;

    // Act
    await d.handleTelegramUpdate(msg(2, 42, '/sair confirmar'));
    const after = await stateOf(d);
    const loosen = await d.handleCommand({
      type: 'MUTATE_RULES',
      rules: { enabledCategories: [], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false },
    });
    const newLink = await d.handleCommand({ type: 'INITIATE_PAIRING_LINK', partnerName: 'Bia' });

    // Assert
    expect(after.paired).toBe(false);
    expect(after.rules).toEqual(before);
    expect(loosen.status).toBe(403);
    expect(newLink.status).toBe(200);
    expect(replies().some((x) => x.includes('Você não é mais o Ajudante'))).toBe(true);
  });

  it('/sair confirmar depois de 10 min é ignorado', async () => {
    const d = await pairedWithBot();
    await d.handleTelegramUpdate(msg(1, 42, '/sair'));
    t.mono += 601_000;

    await d.handleTelegramUpdate(msg(2, 42, '/sair confirmar'));

    expect((await stateOf(d)).paired).toBe(true);
  });

  it('/sair confirmar sem /sair antes é ignorado', async () => {
    const d = await pairedWithBot();

    await d.handleTelegramUpdate(msg(1, 42, '/sair confirmar'));

    expect((await stateOf(d)).paired).toBe(true);
  });

  it('/sair confirmar de outro chat é ignorado', async () => {
    const d = await pairedWithBot();
    await d.handleTelegramUpdate(msg(1, 42, '/sair'));

    await d.handleTelegramUpdate(msg(2, 77, '/sair confirmar'));

    expect((await stateOf(d)).paired).toBe(true);
  });

  it('/sair com espera ativa mantém a espera correndo', async () => {
    const d = await pairedWithBot();
    await d.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN' });
    const startedAtMs = (await stateOf(d)).cooldown.startedAtMs;

    await d.handleTelegramUpdate(msg(1, 42, '/sair'));
    await d.handleTelegramUpdate(msg(2, 42, '/sair confirmar'));

    expect((await stateOf(d)).cooldown.startedAtMs).toBe(startedAtMs);
  });

  it('/sair do Ajudante atual não se perde durante um convite aberto', async () => {
    // Arrange: troca com senha abre um convite por link
    const d = await pairedWithBot();
    const link = await d.handleCommand({ type: 'INITIATE_PAIRING_LINK', partnerName: 'Bia', currentPartnerPassword: partnerPassword });
    expect(link.status).toBe(200);
    inbox = [msg(10, 42, '/sair'), msg(11, 42, '/sair confirmar')];

    // Act
    await d.handleCommand({ type: 'CHECK_PAIRING_STATUS' });

    // Assert
    expect((await stateOf(d)).paired).toBe(false);
    expect(replies().some((x) => x.includes('Você não é mais o Ajudante'))).toBe(true);
  });

  it('bloqueio pedido pelo Ajudante atual durante o convite sobrevive à conclusão da troca', async () => {
    // Arrange
    const d = await pairedWithBot();
    const link = await d.handleCommand({ type: 'INITIATE_PAIRING_LINK', partnerName: 'Bia', currentPartnerPassword: partnerPassword });
    const code = String((link as { pairingLink?: string }).pairingLink ?? '').split('start=')[1] ?? '';
    inbox = [msg(10, 42, '/bloquear reddit.com'), msg(11, 99, `/start ${code}`), msg(12, 99, `/senha ${freshTestCredential()}`)];

    // Act
    const res = await d.handleCommand({ type: 'CHECK_PAIRING_STATUS' });
    const after = await stateOf(d);

    // Assert
    expect(res).toMatchObject({ status: 200, paired: true });
    expect(after.rules.blockedDomains).toContain('reddit.com');
  });

  it('/sair vindo de um grupo é ignorado (qualquer membro poderia tirar o Ajudante)', async () => {
    const d = await pairedWithBot();
    const fromGroup = (id: number, text: string): TelegramUpdate => ({
      update_id: id,
      message: { message_id: id, chat: { id: 42, type: 'group' }, from: { id: 7 }, text },
    });

    await d.handleTelegramUpdate(fromGroup(1, '/sair'));
    await d.handleTelegramUpdate(fromGroup(2, '/sair confirmar'));

    expect((await stateOf(d)).paired).toBe(true);
  });

  it('troca pela espera de 72 h sem senha: novo Ajudante pareado e código REC antigo recusado', async () => {
    // Arrange: espera de troca concluída
    const d = await pairedWithBot();
    expect(oldRecoveryCodes.length).toBe(5);
    expect((await d.handleCommand({ type: 'TRIGGER_EMERGENCY_COOLDOWN', purpose: 'swap' } as DaemonCommand)).status).toBe(200);
    t.wall += 72 * H;
    t.mono += 72 * H;

    // Act: convite sem a senha do atual, novo Ajudante aceita pelo link
    const link = await d.handleCommand({ type: 'INITIATE_PAIRING_LINK', partnerName: 'Bia' });
    expect(link.status).toBe(200);
    const code = String((link as { pairingLink?: string }).pairingLink ?? '').split('start=')[1] ?? '';
    inbox = [msg(20, 99, `/start ${code}`), msg(21, 99, `/senha ${freshTestCredential()}`)];
    const done = await d.handleCommand({ type: 'CHECK_PAIRING_STATUS' });
    const oldCode = await d.handleCommand({ type: 'VERIFY_RECOVERY_CODE', code: oldRecoveryCodes[0]!, target: 'tiktok.com' });

    // Assert
    expect(done).toMatchObject({ status: 200, paired: true });
    expect((await stateOf(d)).cooldown.startedAtMs).toBeNull();
    expect(oldCode.status).toBe(403);
    expect(sent.some((r) => r.endpointUrl.endsWith('/sendMessage') && (r.payload as { chat_id?: unknown }).chat_id === '42' &&
      String((r.payload as { text?: unknown }).text).includes('deixou de ser o Ajudante'))).toBe(true);
  });
});
