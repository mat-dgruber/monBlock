import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MonBlockDaemon } from '../../src/daemon/monblockd.js';
import { TrustedClock } from '../../src/daemon/trusted-clock.js';
import { applyAtomicHostsBlock, removeManagedHostsBlock, runIsolatedSteps } from '../../src/enforcers/hosts-enforcer.js';
import { defaultLinuxCommandExecutor } from '../../src/enforcers/linux-platform-enforcer.js';
import { MacOSPlatformEnforcer } from '../../src/enforcers/platform-enforcer.js';
import { ForegroundHelper, type HelperChild } from '../../src/enforcers/windows-foreground-helper.js';
import { buildTrayMenuTemplate, isTrustedSender, reinstallServiceAction } from '../../src/main/main.js';
import { TripleStateStore } from '../../src/storage/state-store.js';

// Fase 5 do plano de correções do review max (2026-11-29): confiabilidade e falhas silenciosas.
const freshTestCredential = (): string => 'Aa1#' + crypto.randomBytes(12).toString('base64url');
const START = '# >>> MONBLOCK START >>>';
const END = '# <<< MONBLOCK END <<<';

describe('MonBlockDaemon: watchdog e desinstalação (fases 5.1 e 5.4)', () => {
  let tmpDir: string;
  let hostsPath: string;
  let store: TripleStateStore;
  let enforcer: MacOSPlatformEnforcer;
  let sendOk: boolean;
  let alerts: string[];
  let password: string;
  const t = { wall: 1_700_000_000_000, mono: 0 };

  const build = (onUninstalled?: () => void) =>
    new MonBlockDaemon({
      store,
      enforcer,
      clock: new TrustedClock({ wallNow: () => t.wall, monoNowMs: () => t.mono }),
      osBootTimeMs: () => t.wall - 3600_000,
      onUninstalled,
      telegramClient: {
        sendAlert: async (text: string) => {
          alerts.push(text);
          return { ok: sendOk };
        },
        ping: async () => ({ ok: true }),
      } as any,
    });

  const paired = async (onUninstalled?: () => void) => {
    const d = build(onUninstalled);
    await d.handleCommand({ type: 'PAIR_PARTNER', password, telegramChatId: '111' });
    return d;
  };

  beforeEach(() => {
    t.wall = 1_700_000_000_000;
    t.mono = 0;
    sendOk = true;
    alerts = [];
    password = freshTestCredential();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-f5-'));
    hostsPath = path.join(tmpDir, 'hosts');
    fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
    store = new TripleStateStore({
      primaryPath: path.join(tmpDir, 'a'),
      keychainPath: path.join(tmpDir, 'b'),
      sealPath: path.join(tmpDir, 'c'),
      integrityKey: 'f5-key',
    });
    enforcer = new MacOSPlatformEnforcer({ hostsPath, firefoxPlistPath: path.join(tmpDir, 'ff.plist'), commandExecutor: async () => undefined });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('falha ao aplicar as regras no tick vira drift apply:<erro> e o tick não lança', async () => {
    // Arrange
    const d = await paired();
    vi.spyOn(enforcer, 'applyWebRules').mockRejectedValue(new Error('EBUSY hosts'));

    // Act
    const { drift } = await d.tick();

    // Assert
    expect(drift).toContain('apply:EBUSY hosts');
    expect(alerts.some((a) => a.includes('apply:EBUSY hosts'))).toBe(true);
  });

  it('o throttle de 1 h do alerta de drift só conta depois de um envio confirmado', async () => {
    // Arrange
    const d = await paired();
    vi.spyOn(enforcer, 'applyWebRules').mockRejectedValue(new Error('falhou'));
    sendOk = false;

    // Act: 1º envio falha; o próximo tick (1 min depois) tenta de novo
    await d.tick();
    t.wall += 60_000;
    t.mono += 60_000;
    sendOk = true;
    await d.tick();
    t.wall += 60_000;
    t.mono += 60_000;
    await d.tick();

    // Assert: 2 tentativas (falha + sucesso) e depois o throttle segura
    expect(alerts.filter((a) => a.includes('apply:falhou'))).toHaveLength(2);
  });

  it('adulteração vista ao ler os cofres vira alerta ao Ajudante', async () => {
    // Arrange
    const d = await paired();
    await d.tick();
    alerts = [];
    fs.writeFileSync(path.join(tmpDir, 'b'), '{"adulterado":true}');

    // Act
    await d.handleCommand({ type: 'GET_STATE' }); // a leitura do comando detecta e cura
    t.wall += 60_000;
    t.mono += 60_000;
    await d.tick();

    // Assert
    expect(alerts.some((a) => a.startsWith('🚨'))).toBe(true);
  });

  it('limpeza da desinstalação com falha responde 500 e reaplica a proteção', async () => {
    // Arrange
    const onUninstalled = vi.fn();
    const d = await paired(onUninstalled);
    vi.spyOn(enforcer, 'restoreSystemCleanState').mockRejectedValue(new Error('Limpeza incompleta: hosts'));
    const apply = vi.spyOn(enforcer, 'applyWebRules');

    // Act
    const res = await d.handleCommand({ type: 'UNINSTALL_AUTHORIZED', password });

    // Assert
    expect(res.status).toBe(500);
    expect(onUninstalled).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalled();
  });

  it('desinstalador que não agenda responde 500; depois do 200 o tick não reaplica regras', async () => {
    // Arrange
    const failing = await paired(() => {
      throw new Error('tarefa de desinstalação não agendada');
    });

    // Act
    const failed = await failing.handleCommand({ type: 'UNINSTALL_AUTHORIZED', password });

    // Assert
    expect(failed.status).toBe(500);

    // Arrange: desinstalação que dá certo
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir);
    fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n', 'utf8');
    const ok = await paired(() => undefined);
    const apply = vi.spyOn(enforcer, 'applyWebRules');

    // Act
    const res = await ok.handleCommand({ type: 'UNINSTALL_AUTHORIZED', password });
    apply.mockClear();
    await ok.tick();

    // Assert
    expect(res.status).toBe(200);
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('hosts na desinstalação (fase 5.5)', () => {
  let dir: string;
  let hosts: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-f5-hosts-'));
    hosts = path.join(dir, 'hosts');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('tira só o bloco e preserva linha acrescentada depois da instalação', () => {
    // Arrange
    fs.writeFileSync(hosts, '127.0.0.1 localhost\n');
    applyAtomicHostsBlock(hosts, ['tiktok.com']);
    fs.appendFileSync(hosts, '10.0.0.5 nas.local\n');

    // Act
    const how = removeManagedHostsBlock(hosts);

    // Assert
    const out = fs.readFileSync(hosts, 'utf8');
    expect(how).toBe('stripped');
    expect(out).not.toContain(START);
    expect(out).toContain('10.0.0.5 nas.local');
    expect(out).toContain('127.0.0.1 localhost');
  });

  it('hosts igual ao backup depois de limpo: volta os bytes originais exatos', () => {
    // Arrange
    const original = '127.0.0.1 localhost\r\n# fim   \r\n';
    fs.writeFileSync(hosts, original);
    applyAtomicHostsBlock(hosts, ['tiktok.com']);

    // Act
    const how = removeManagedHostsBlock(hosts);

    // Assert
    expect(how).toBe('backup');
    expect(fs.readFileSync(hosts, 'utf8')).toBe(original);
  });

  it('o backup criado com o bloco já no hosts não guarda o bloco', () => {
    // Arrange
    fs.writeFileSync(hosts, `127.0.0.1 localhost\n\n${START}\n0.0.0.0 x.com\n${END}\n`);

    // Act
    applyAtomicHostsBlock(hosts, ['tiktok.com']);

    // Assert
    expect(fs.readFileSync(`${hosts}.monblock.bak`, 'utf8')).not.toContain(START);
  });

  it('hosts sumiu e o backup tem o bloco: não restaura o bloco', () => {
    // Arrange
    fs.writeFileSync(`${hosts}.monblock.bak`, `${START}\n0.0.0.0 x.com\n${END}\n`);

    // Act
    const how = removeManagedHostsBlock(hosts);

    // Assert
    expect(how).toBe('none');
    expect(fs.existsSync(hosts)).toBe(false);
  });
});

describe('runIsolatedSteps (fase 5.4)', () => {
  it('roda todos os passos e lança no fim com os que falharam', async () => {
    // Arrange
    const ran: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // Act
    const run = runIsolatedSteps([
      ['a', () => ran.push('a')],
      ['b', () => {
        throw new Error('travado');
      }],
      ['c', async () => ran.push('c')],
    ]);

    // Assert
    await expect(run).rejects.toThrow('Limpeza incompleta: b');
    expect(ran).toEqual(['a', 'c']);
  });
});

describe('executor do Linux como root (fase 5.7)', () => {
  it('falha do comando é registrada e propagada', async () => {
    // Arrange
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // Act
    const run = defaultLinuxCommandExecutor(true)('comando-que-nao-existe-monblock', []);

    // Assert
    await expect(run).rejects.toBeTruthy();
    expect(log).toHaveBeenCalled();
  });
});

class StuckChild extends EventEmitter implements HelperChild {
  stdout = new EventEmitter();
  answer = false;
  stdin = {
    write: (s: string) => {
      if (s === 'probe\n' && this.answer) setTimeout(() => this.stdout.emit('data', Buffer.from('{"proc":"chrome","title":"x"}\r\n')), 1);
      return true;
    },
    end: () => {},
  };
  constructor() {
    super();
    setTimeout(() => this.stdout.emit('data', Buffer.from('{"ready":true}\r\n')), 1);
  }
  kill() {
    this.emit('exit', null);
    return true;
  }
}

describe('ForegroundHelper: timeouts seguidos (fase 5.3)', () => {
  it('5 probes sem resposta → degraded com um aviso único; uma resposta volta a ready', async () => {
    // Arrange
    let answer = false;
    const onDegraded = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const helper = new ForegroundHelper({
      spawnFn: () => {
        const c = new StuckChild();
        c.answer = answer;
        return c;
      },
      probeTimeoutMs: 5,
      onDegraded,
    });

    // Act
    for (let i = 0; i < 7; i++) await helper.probe();
    const degraded = helper.status();
    answer = true;
    await helper.probe();

    // Assert
    expect(degraded).toBe('degraded');
    expect(onDegraded).toHaveBeenCalledTimes(1);
    expect(helper.status()).toBe('ready');
  });

  it('revive tira o helper de unavailable', async () => {
    // Arrange
    const helper = new ForegroundHelper({
      spawnFn: () => {
        const c = new EventEmitter() as any;
        c.stdout = new EventEmitter();
        c.stdin = { write: () => true, end: () => {} };
        c.kill = () => true;
        setTimeout(() => c.emit('exit', 1), 1);
        return c;
      },
      maxStartFailures: 1,
      readyTimeoutMs: 20,
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await helper.probe();
    expect(helper.status()).toBe('unavailable');

    // Act
    helper.revive();

    // Assert
    expect(helper.status()).toBe('idle');
  });
});

describe('Electron (fases 5.3 e 5.8)', () => {
  const handlers = { onQuickAdd: () => {}, onRequestUnblock: () => {}, onEnterToken: () => {}, onOpenDashboard: () => {}, onQuit: () => {} };

  it('a bandeja mostra "Camada 3 desligada" quando o vigia parou', () => {
    const on = buildTrayMenuTemplate({ active: true, layer3Off: true }, handlers);
    const off = buildTrayMenuTemplate({ active: true }, handlers);
    expect(on.some((i) => i.id === 'layer3-off' && i.label?.startsWith('Camada 3 desligada'))).toBe(true);
    expect(off.some((i) => i.id === 'layer3-off')).toBe(false);
  });

  it('isTrustedSender exige a janela principal e um frame da pasta do app', () => {
    const main = {};
    const frame = (url: string) => ({ url });
    expect(isTrustedSender({ sender: main, senderFrame: frame('file:///app/dist/renderer/index.html') }, main, '/app/dist', 'darwin')).toBe(true);
    expect(isTrustedSender({ sender: {}, senderFrame: frame('file:///app/dist/renderer/index.html') }, main, '/app/dist', 'darwin')).toBe(false);
    expect(isTrustedSender({ sender: main, senderFrame: frame('https://evil.example/') }, main, '/app/dist', 'darwin')).toBe(false);
    expect(isTrustedSender({ sender: main, senderFrame: null }, main, '/app/dist', 'darwin')).toBe(false);
    expect(isTrustedSender({ sender: main, senderFrame: frame('file:///app/dist/x.html') }, null, '/app/dist', 'darwin')).toBe(false);
  });

  it('reinstalar serviço: .pkg no macOS, install-service.ps1 elevado no Windows, nada no Linux', () => {
    expect(reinstallServiceAction('darwin', '/Applications/monBlock.app/Contents/MacOS/monBlock', '/Applications/monBlock.app/Contents/Resources')).toEqual({
      kind: 'open',
      path: '/Applications/monBlock.app/Contents/Resources/monblockd.pkg',
    });
    expect(reinstallServiceAction('linux', '/opt/monblock/monblock', '/opt/monblock/resources')).toEqual({ kind: 'unsupported' });
    const win = reinstallServiceAction('win32', 'C:\\Program Files\\monBlock\\app\\monBlock.exe', 'x', { SystemRoot: 'C:\\Windows' });
    expect(win.kind).toBe('exec');
    if (win.kind !== 'exec') return;
    expect(win.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    const cmd = win.args[win.args.length - 1];
    expect(cmd).toContain('-Verb RunAs');
    expect(cmd).toContain("'\"C:\\Program Files\\monBlock\\install-service.ps1\"'");
    expect(cmd).toContain('exit $p.ExitCode');
  });
});
