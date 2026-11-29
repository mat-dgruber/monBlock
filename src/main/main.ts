/**
 * Processo Principal Electron & Menu da Tray macOS do monBlock (MOD-04).
 *
 * Implementa:
 * - Configuração Zero-Trust da BrowserWindow (`nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`)
 * - Validação estrita de navegação (`validateNavigationUrl`) bloqueando origens externas
 * - Modelo da Barra de Menu / System Tray macOS (`buildTrayMenuTemplate`) sem opção de desativar o bloqueio (`INV-UI-TRAY-03`)
 * - Independência da janela em relação ao bloqueio (`handleWindowCloseEvent` — `RN-LIFE-01`)
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProblem, type DaemonCommand, type DaemonResponse } from '../daemon/monblockd.js';
import { PREDEFINED_CATEGORIES } from '../domain/categories.js';
import { evaluateUrlAndTitle } from '../domain/rule-engine.js';
import { MacOSBrowserWatcher } from '../enforcers/macos-watcher.js';
import { ForegroundHelper } from '../enforcers/windows-foreground-helper.js';
import { WindowsBrowserTabAdapter, WindowsBrowserWatcher, readWindowsDefaultBrowser } from '../enforcers/windows-watcher.js';
import { createDefaultPersistentState } from '../storage/state-store.js';
import { DaemonClient } from './daemon-client.js';
import { migrateLegacyVaults, readUserVaultKey } from './legacy-migration.js';
import { AppNotificationManager } from './notifications.js';
import { readDaemonPublicKey, verifySnapshot, type SignedSnapshot } from '../daemon/secure-channel.js';
import type { ProtectionRuleset } from '../storage/state-store.js';
import { applyWindowsAppIdentity, trayIconSpec } from './platform-shell.js';
import { startBrowserWatcherLoop, type WatcherLoopState } from './watcher-loop.js';
import { checkForAppUpdates, downloadAppUpdate } from './updater.js';

/** Socket do `monblockd` root por SO (ADR-0007, ADR-0013). Override só em build não empacotado (dev/CI). */
export const DAEMON_SOCKET_PATH =
  process.platform === 'win32'
    ? '\\\\.\\pipe\\monblockd'
    : process.platform === 'linux'
      ? '/run/monblock/monblockd.sock'
      : '/var/run/monblock/monblockd.sock';
/** Perfil gerado pelo `build-pkg.sh` e instalado pelo `.pkg` (`HELPER_DIR` do daemon). */
const BROWSER_PROFILE_PATH = '/Library/PrivilegedHelperTools/com.ccat.monblockd/monblock-browsers.mobileconfig';
/** Ajustes > Geral > Gerenciamento de Dispositivos (spike 2026-11-06, macOS 27). */
const PROFILES_SETTINGS_URL = 'x-apple.systempreferences:com.apple.Profiles-Settings.extension';

const CURRENT_DIR =
  typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

// MARK: - Tipos e Contratos do Processo Main

export interface SecureWindowOptions {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  show: boolean;
  backgroundColor: string;
  title: string;
  webPreferences: {
    nodeIntegration: boolean;
    contextIsolation: boolean;
    sandbox: boolean;
    webSecurity: boolean;
    allowRunningInsecureContent: boolean;
    preload: string;
  };
}

export interface TrayStatusSnapshot {
  active: boolean;
  partnerName?: string | null;
  temporaryUnlockRemainingFormatted?: string | null;
  cooldownRemainingFormatted?: string | null;
}

/**
 * Texto ao lado do ícone da barra de menu (sem assets novos): "?" = proteção não verificada,
 * "!" = falta aprovar o perfil dos navegadores, vazio = tudo certo.
 */
export function trayTitleFor(state: { browserProfileInstalled?: boolean | null } | null): string {
  if (!state) return ' ?';
  return state.browserProfileInstalled === false ? ' !' : '';
}

export interface TrayActionHandlers {
  onQuickAdd: () => void;
  onRequestUnblock: () => void;
  onEnterToken: () => void;
  onOpenDashboard: () => void;
  onQuit: () => void;
}

export interface TrayMenuItem {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator';
  enabled?: boolean;
  click?: () => void;
  icon?: Electron.NativeImage;
}

// MARK: - Funções Puras de Segurança e Ciclo de Vida

/**
 * Cria as opções seguras de `BrowserWindow` respeitando a Tríade Zero-Trust (`ADR-0001`, `RN-UI-03`)
 * e eliminando o white flash no boot (`show: false`, `backgroundColor: '#F6F4EE'`).
 */
export function createSecureWindowOptions(
  preloadPath: string = path.join(CURRENT_DIR, '../preload/preload-bridge.cjs')
): SecureWindowOptions {
  return {
    width: 1120,
    height: 760,
    minWidth: 880,
    minHeight: 620,
    show: false,
    backgroundColor: '#F6F4EE',
    title: 'monBlock — Guardião de Foco & Compromisso (CCAT)',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: preloadPath,
    },
  };
}

/**
 * Valida se uma URL de navegação é permitida dentro da `BrowserWindow`.
 * Permite apenas `file://` da aplicação (`/renderer/index.html`, `/docs/design/blocked-page.html`
 * ou dentro de `allowedFileRoot`) ou o servidor loopback `http://127.0.0.1:49152`.
 */
export function validateNavigationUrl(rawUrl: string, allowedFileRoot?: string): boolean {
  try {
    if (rawUrl.includes('..') || decodeURIComponent(rawUrl).includes('..')) {
      return false;
    }
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'file:') {
      const decodedPath = decodeURIComponent(parsed.pathname);
      if (decodedPath.includes('..')) {
        return false;
      }
      const normalizedPath = path.posix.normalize(decodedPath);
      if (
        normalizedPath.endsWith('/renderer/index.html') ||
        normalizedPath.endsWith('/docs/design/blocked-page.html')
      ) {
        return true;
      }
      if (allowedFileRoot) {
        const normalizedRoot = path.posix.normalize(allowedFileRoot).replace(/\/+$/, '');
        if (
          normalizedPath === normalizedRoot ||
          normalizedPath.startsWith(`${normalizedRoot}/`)
        ) {
          return true;
        }
      }
      return false;
    }
    if (
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      parsed.port === '49152'
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Constrói o template do menu da Tray (Menu Bar do macOS).
 *
 * Invariante Crítica (`INV-UI-TRAY-03`):
 * O menu da Tray JAMAIS inclui opção de desativar o bloqueio. "Sair" encerra só a interface:
 * a imposição vive no `monblockd` root (ADR-0007) e segue ativa com o app fechado.
 */
export function buildTrayMenuTemplate(
  state: TrayStatusSnapshot,
  handlers: TrayActionHandlers,
  icons?: Partial<Record<'quick-add' | 'request-unblock' | 'enter-token' | 'open-dashboard', Electron.NativeImage>>
): TrayMenuItem[] {
  let headerLabel = 'monBlock — Proteção não verificada';
  if (state.active) headerLabel = 'monBlock — Proteção ativa';
  if (state.temporaryUnlockRemainingFormatted) {
    headerLabel = `monBlock — Pausa temporária (${state.temporaryUnlockRemainingFormatted})`;
  } else if (state.cooldownRemainingFormatted) {
    headerLabel = `monBlock — Espera de 72h (${state.cooldownRemainingFormatted})`;
  } else if (state.partnerName) {
    headerLabel = `monBlock — Proteção ativa • Ajudante: ${state.partnerName}`;
  }

  return [
    {
      id: 'status-header',
      label: headerLabel,
      enabled: false,
    },
    { type: 'separator' },
    {
      id: 'quick-add',
      label: 'Bloquear site ou palavra-chave...',
      icon: icons?.['quick-add'],
      click: () => handlers.onQuickAdd(),
    },
    { type: 'separator' },
    {
      id: 'request-unblock',
      label: 'Solicitar desbloqueio ao Ajudante...',
      icon: icons?.['request-unblock'],
      click: () => handlers.onRequestUnblock(),
    },
    {
      id: 'enter-token',
      label: 'Inserir código de liberação...',
      icon: icons?.['enter-token'],
      click: () => handlers.onEnterToken(),
    },
    { type: 'separator' },
    {
      id: 'open-dashboard',
      label: 'Abrir painel principal',
      icon: icons?.['open-dashboard'],
      click: () => handlers.onOpenDashboard(),
    },
    { type: 'separator' },
    {
      id: 'quit',
      label: 'Sair do monBlock (a proteção continua ativa)',
      click: () => handlers.onQuit(),
    },
  ];
}

/**
 * Trata o evento de fechamento da janela principal (`RN-LIFE-01`):
 * Oculta a janela mantendo a Tray viva, exceto quando o app está saindo
 * (sem isso, cancelar o close da janela cancela o quit e o app não fecha).
 */
export function handleWindowCloseEvent(
  event: { preventDefault: () => void },
  win: { hide: () => void },
  isQuitting = false
): void {
  if (!isQuitting) {
    event.preventDefault();
    win.hide();
  }
}

// MARK: - Bootstrap Real do Runtime Electron (Processo Principal, Tray macOS & IPC)

export async function bootstrapElectronRuntime(): Promise<void> {
  if (typeof process === 'undefined' || !process.versions?.electron) {
    return;
  }

  const electron = await import('electron');
  const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, powerMonitor, safeStorage, shell } = electron;
  const notificationManager = new AppNotificationManager({ notificationClass: electron.Notification });
  applyWindowsAppIdentity(app);

  const gotSingleLock = app.requestSingleInstanceLock();
  if (!gotSingleLock) {
    app.quit();
    return;
  }

  await app.whenReady();

  let mainWindow: InstanceType<typeof BrowserWindow> | null = null;
  let tray: InstanceType<typeof Tray> | null = null;
  let isQuitting = false;
  app.on('before-quit', () => {
    isQuitting = true;
  });

  // O Electron é só cliente: estado, segredos, relógio e imposição vivem no monblockd root.
  // Sem fallback para daemon em processo: parar o serviço não pode devolver o app ao modo userland.
  const socketPath =
    !app.isPackaged && process.env.MONBLOCK_SOCKET_PATH ? process.env.MONBLOCK_SOCKET_PATH : DAEMON_SOCKET_PATH;
  // B2 (ADR-0019): no Windows instalado, o app só conversa com o daemon por canal autenticado e cifrado.
  // Fixo no build (`app.isPackaged`), sem variável de ambiente nem argumento que desligue. A pública vem
  // de `{app}\daemon.pub`, achada pelo próprio executável (antes vinha de `process.env.ProgramFiles`,
  // que a pessoa controla); só admin grava em `{app}`. Substitui a checagem por PowerShell (W21).
  const requireDaemonChannel = process.platform === 'win32' && app.isPackaged;
  const daemonPublicKeyPath = path.join(path.dirname(process.execPath), '..', 'daemon.pub');
  const daemonClient = new DaemonClient({
    socketPath,
    requireChannel: requireDaemonChannel,
    daemonPublicKey: () => readDaemonPublicKey(daemonPublicKeyPath),
  });

  // B2: regras assinadas pelo daemon, guardadas no perfil para o boot com o daemon fora. Só valem com a
  // assinatura conferida e por até 7 dias; editar o arquivo invalida (não há como afrouxar por aqui).
  const snapshotFile = path.join(app.getPath('userData'), 'rules-snapshot.json');
  const saveRulesSnapshot = (snap: SignedSnapshot | undefined): void => {
    if (!snap || !requireDaemonChannel) return;
    try {
      fs.writeFileSync(snapshotFile, JSON.stringify(snap));
    } catch {
      // perfil sem escrita: o boot seguinte usa só as regras padrão
    }
  };
  const loadRulesSnapshot = (): ProtectionRuleset | null => {
    if (!requireDaemonChannel) return null;
    const key = readDaemonPublicKey(daemonPublicKeyPath);
    if (!key) return null;
    try {
      return verifySnapshot<ProtectionRuleset>(JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) as SignedSnapshot, key, Date.now());
    } catch {
      return null;
    }
  };
  const call = async (cmd: DaemonCommand): Promise<DaemonResponse> => {
    try {
      return await daemonClient.call(cmd);
    } catch {
      return buildProblem(
        503,
        'Proteção não verificada',
        'O serviço do monBlock não está respondendo. Reinstale o serviço para restaurar a proteção.',
        '/ipc/monblockd'
      );
    }
  };
  // RN-DAEMON-10: uma tentativa por execução, na primeira vez que o daemon responde.
  let migrationAttempted = false;
  daemonClient.on('status', (status) => {
    mainWindow?.webContents.send('monblock:daemon-status', status);
    void refreshTrayMenu();
    if (status !== 'online' || migrationAttempted) return;
    migrationAttempted = true;
    const vaultsDir = path.join(app.getPath('userData'), 'vaults');
    void migrateLegacyVaults({
      vaultsDir,
      key: readUserVaultKey(path.join(vaultsDir, 'vault.key'), safeStorage),
      call,
    }).then((result) => {
      if (result === 'failed') console.error('[monBlock] Migração dos cofres antigos falhou; nova tentativa no próximo início.');
      if (result === 'migrated') mainWindow?.webContents.send('monblock:daemon-status', status);
    });
  });

  const navigateMainWindow = (viewId: string): void => {
    if (!mainWindow) return;
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    mainWindow.focus();
    mainWindow.webContents.send('monblock:tray-navigate', viewId);
  };

  let isRefreshingTray = false;
  const refreshTrayMenu = async (): Promise<void> => {
    if (!tray || isRefreshingTray) return;
    isRefreshingTray = true;
    try {
      const stateRes = await call({ type: 'GET_STATE' });
      const pubState = 'state' in stateRes ? (stateRes.state as any) : null;
      const hasMenuSymbol = typeof (nativeImage as any).createMenuSymbol === 'function';

      let temporaryUnlockRemainingFormatted: string | null = null;
      if (pubState?.temporaryGrants && Array.isArray(pubState.temporaryGrants) && pubState.temporaryGrants.length > 0) {
        const now = Date.now();
        const activeGrants = pubState.temporaryGrants.filter((g: any) => g.expiresAtMs > now);
        if (activeGrants.length > 0) {
          const maxExpiry = Math.max(...activeGrants.map((g: any) => g.expiresAtMs));
          const remainingSeconds = Math.max(0, Math.ceil((maxExpiry - now) / 1000));
          const mins = Math.floor(remainingSeconds / 60);
          const secs = remainingSeconds % 60;
          temporaryUnlockRemainingFormatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        }
      }

      let cooldownRemainingFormatted: string | null = null;
      if (pubState?.cooldown?.active && typeof pubState.cooldown.startedAtMs === 'number') {
        const now = Date.now();
        const remainingMs = Math.max(0, 72 * 3600_000 - Math.max(0, now - pubState.cooldown.startedAtMs));
        const remainingSeconds = Math.ceil(remainingMs / 1000);
        const hours = Math.floor(remainingSeconds / 3600);
        const mins = Math.floor((remainingSeconds % 3600) / 60);
        const secs = remainingSeconds % 60;
        cooldownRemainingFormatted = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      }

      const partnerName = pubState?.partner?.paired
        ? (pubState?.bot?.username ? `@${pubState.bot.username}` : 'Pareado')
        : null;

      const menuItems = buildTrayMenuTemplate(
        {
          active: Boolean(pubState),
          partnerName,
          temporaryUnlockRemainingFormatted,
          cooldownRemainingFormatted,
        },
        {
          onQuickAdd: () => navigateMainWindow('rules'),
          onRequestUnblock: () => navigateMainWindow('partner'),
          onEnterToken: () => navigateMainWindow('partner'),
          onOpenDashboard: () => navigateMainWindow('categories'),
          onQuit: () => app.quit(),
        },
        process.platform === 'darwin' && hasMenuSymbol ? {
          'quick-add': (nativeImage as any).createMenuSymbol('plus.circle'),
          'request-unblock': (nativeImage as any).createMenuSymbol('person.crop.circle.badge.questionmark'),
          'enter-token': (nativeImage as any).createMenuSymbol('key'),
          'open-dashboard': (nativeImage as any).createMenuSymbol('square.grid.2x2'),
        } : undefined
      );
      tray.setContextMenu(Menu.buildFromTemplate(menuItems));
      if (process.platform === 'darwin') tray.setTitle(trayTitleFor(pubState));
    } catch (err) {
      console.error('[monBlock] Falha ao atualizar menu da tray:', err);
    } finally {
      isRefreshingTray = false;
    }
  };

  // Registro dos canais IPC conectados ao MonBlockDaemon
  ipcMain.handle('monblock:get-state', () => call({ type: 'GET_STATE' }));
  // Fonte única das categorias para a UI (RN-WEB-08): resumo + amostra, nunca a lista inteira.
  ipcMain.handle('monblock:get-categories', () =>
    PREDEFINED_CATEGORIES.map((c) => ({
      id: c.id,
      namePt: c.namePt,
      domainCount: c.domains.length,
      keywordCount: c.keywords.length,
      sampleDomains: c.domains.slice(0, 12),
      sampleKeywords: c.keywords.slice(0, 8),
    }))
  );
  // Teste de endereço com o mesmo motor do vigia (palavra inteira, sufixo de domínio).
  ipcMain.handle('monblock:check-url', (_event, payload: { input: string; rules: Record<string, unknown> }) => {
    const r = (payload?.rules ?? {}) as Record<string, unknown>;
    const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const inputStr = String(payload?.input ?? '').trim();
    return evaluateUrlAndTitle({
      url: inputStr,
      title: inputStr,
      state: {
        enabledCategories: arr(r.enabledCategories),
        blockedDomains: arr(r.blockedDomains),
        allowlistDomains: arr(r.allowlistDomains),
        keywords: arr(r.keywords),
        lockIncognito: false,
      },
    });
  });
  ipcMain.handle('monblock:daemon-status', () => daemonClient.status);
  // A versão exibida vem do app (package.json), não de um texto fixo no HTML.
  ipcMain.handle('monblock:app-version', () => app.getVersion());

  // Reinstala o serviço abrindo o .pkg embutido no app (Fase 8); erro vira mensagem para a UI.
  ipcMain.handle('monblock:reinstall-service', async () => {
    const error = await shell.openPath(path.join(process.resourcesPath, 'monblockd.pkg'));
    return error ? { status: 500, detail: `Não foi possível abrir o instalador: ${error}` } : { status: 200 };
  });

  // Verificação e download assistido de atualizações (In-App Updater)
  // Zero-Trust: o download usa só o que o próprio processo principal verificou. Antes, URL e hash vinham do
  // renderer, e um renderer comprometido poderia mandar baixar e abrir qualquer executável.
  let lastUpdateCheck: Awaited<ReturnType<typeof checkForAppUpdates>> | null = null;
  ipcMain.handle('monblock:check-updates', async () => {
    const currentVersion = app.getVersion();
    const result = await checkForAppUpdates({ currentVersion });
    lastUpdateCheck = result;
    if (result.hasUpdate && result.latestVersion) {
      notificationManager.notify({
        id: 'update-available',
        title: 'monBlock — Atualização disponível',
        body: `Nova versão v${result.latestVersion} disponível para instalação.`,
      });
    }
    return result;
  });

  ipcMain.handle('monblock:download-update', async () => {
    if (!lastUpdateCheck?.hasUpdate || !lastUpdateCheck.installerUrl) {
      return { success: false, error: 'Nenhuma atualização verificada para esta plataforma.' };
    }
    const res = await downloadAppUpdate({
      installerUrl: lastUpdateCheck.installerUrl,
      expectedSha256: lastUpdateCheck.sha256,
    });
    if (res.success && res.installerPath) {
      notificationManager.notify({
        id: 'update-downloaded',
        title: 'monBlock — Atualização pronta',
        body: 'O instalador foi aberto para conclusão da atualização.',
        force: true,
      });
      await shell.openPath(res.installerPath);
    }
    return res;
  });

  // Sem parâmetros do renderer: caminho e URL fixos. Rebaixa o perfil só se o daemon não o vê instalado
  // (o macOS descarta perfis baixados e não aprovados; baixar de novo um já instalado duplica a entrada).
  ipcMain.handle('monblock:open-profile-settings', async () => {
    try {
      const res = await call({ type: 'GET_STATE' });
      if (!('state' in res && res.state.browserProfileInstalled === true)) {
        const error = await shell.openPath(BROWSER_PROFILE_PATH);
        if (error) return { status: 500, detail: `Não foi possível abrir o perfil dos navegadores: ${error}` };
      }
      await shell.openExternal(PROFILES_SETTINGS_URL);
      return { status: 200 };
    } catch (err) {
      return { status: 500, detail: `Não foi possível abrir os Ajustes: ${(err as Error).message}` };
    }
  });

  ipcMain.handle('monblock:set-bot-token', async (_event, payload: { token?: string; currentPartnerPassword?: string }) => {
    return call({
      type: 'SET_BOT_TOKEN',
      token: payload?.token ?? '',
      currentPartnerPassword: payload?.currentPartnerPassword,
    });
  });

  ipcMain.handle('monblock:initiate-pairing-link', async (_event, payload: { partnerName?: string; currentPartnerPassword?: string }) => {
    return call({
      type: 'INITIATE_PAIRING_LINK',
      partnerName: payload?.partnerName ?? '',
      currentPartnerPassword: payload?.currentPartnerPassword,
    });
  });

  ipcMain.handle('monblock:initiate-pairing', async (_event, payload: {
    partnerName?: string;
    telegramChatId?: string;
    currentPartnerPassword?: string;
  }) => {
    return call({
      type: 'INITIATE_PAIRING',
      partnerName: payload?.partnerName ?? '',
      telegramChatId: payload?.telegramChatId ?? '',
      currentPartnerPassword: payload?.currentPartnerPassword,
    });
  });

  ipcMain.handle('monblock:check-pairing-status', async () => {
    const res = await call({ type: 'CHECK_PAIRING_STATUS' });
    if (res.status === 200 && 'paired' in res && res.paired) {
      await refreshTrayMenu();
    }
    return res;
  });

  ipcMain.handle('monblock:cancel-pairing', async () => {
    return call({ type: 'CANCEL_PAIRING' });
  });

  ipcMain.handle('monblock:pair-partner', async (_event, payload: {
    partnerName?: string;
    telegramChatId?: string;
    password?: string;
  }) => {
    const res = await call({
      type: 'PAIR_PARTNER',
      password: payload?.password ?? '',
      telegramChatId: payload?.telegramChatId,
    });
    await refreshTrayMenu();
    return res;
  });

  ipcMain.handle('monblock:enable-category', async (_event, payload: { categoryId: string }) => {
    const current = await call({ type: 'GET_STATE' });
    if (!('state' in current)) return current;
    const prevRules = current.state.rules;
    const nextCategories = Array.from(new Set([...prevRules.enabledCategories, payload.categoryId]));
    return call({
      type: 'MUTATE_RULES',
      rules: { ...prevRules, enabledCategories: nextCategories },
    });
  });

  ipcMain.handle('monblock:add-batch-domains', async (_event, payload: { domains: string[] }) => {
    const current = await call({ type: 'GET_STATE' });
    if (!('state' in current)) return current;
    const prevRules = current.state.rules;
    const nextDomains = Array.from(new Set([...prevRules.blockedDomains, ...(payload.domains ?? [])]));
    return call({
      type: 'MUTATE_RULES',
      rules: { ...prevRules, blockedDomains: nextDomains },
    });
  });

  ipcMain.handle('monblock:add-keywords', async (_event, payload: { keywords: string[] }) => {
    const current = await call({ type: 'GET_STATE' });
    if (!('state' in current)) return current;
    const prevRules = current.state.rules;
    const nextKeywords = Array.from(new Set([...prevRules.keywords, ...(payload.keywords ?? [])]));
    return call({
      type: 'MUTATE_RULES',
      rules: { ...prevRules, keywords: nextKeywords },
    });
  });

  // Voltar a bloquear um endereço liberado é endurecer a regra: não exige senha do Ajudante.
  ipcMain.handle('monblock:remove-allowlist-domain', async (_event, payload: { domain: string }) => {
    const current = await call({ type: 'GET_STATE' });
    if (!('state' in current)) return current;
    const prevRules = current.state.rules;
    return call({
      type: 'MUTATE_RULES',
      rules: { ...prevRules, allowlistDomains: prevRules.allowlistDomains.filter((d) => d !== payload.domain) },
    });
  });

  ipcMain.handle('monblock:request-unblock', async (_event, payload: {
    domain?: string;
    reason?: string;
    durationMinutes?: number;
    ruleLabel?: string;
    title?: string;
  }) => {
    return call({
      type: 'CREATE_UNBLOCK_REQUEST',
      domain: String(payload?.domain ?? '').trim(),
      reason: String(payload?.reason ?? '').trim(),
      durationMinutes: payload?.durationMinutes,
      ruleLabel: payload?.ruleLabel,
      title: payload?.title,
    });
  });

  ipcMain.handle('monblock:verify-offline-token', async (_event, payload: {
    challengeCode: string;
    token: string;
    target?: string;
  }) => {
    const res = await call({
      type: 'VERIFY_OFFLINE_TOKEN',
      challengeCode: payload.challengeCode,
      token: payload.token,
      target: payload.target,
    });
    await refreshTrayMenu();
    return res;
  });

  ipcMain.handle('monblock:verify-recovery-code', async (_event, payload: {
    recoveryCode: string;
    target: string;
  }) => {
    if (!payload || typeof payload.recoveryCode !== 'string' || typeof payload.target !== 'string' || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(payload.target.trim())) {
      return { status: 400, detail: 'Informe um código e um domínio específico para a recuperação.' };
    }
    const res = await call({
      type: 'VERIFY_RECOVERY_CODE',
      code: payload.recoveryCode,
      target: payload.target.trim(),
    });
    await refreshTrayMenu();
    return res;
  });

  ipcMain.handle('monblock:trigger-emergency-cooldown', async () => {
    const res = await call({ type: 'TRIGGER_EMERGENCY_COOLDOWN' });
    await refreshTrayMenu();
    return res;
  });

  ipcMain.handle('monblock:request-authorized-uninstall', async (_event, payload: {
    authMethod: 'PASSWORD' | 'PERMANENT_TOKEN' | 'COOLDOWN_72H';
    credential: string;
    challengeCode?: string;
  }) => {
    const res = await call({
      type: 'UNINSTALL_AUTHORIZED',
      password: payload.authMethod === 'PASSWORD' ? payload.credential : undefined,
      token: payload.authMethod === 'PERMANENT_TOKEN' ? payload.credential : undefined,
      challengeCode: payload.challengeCode,
    });
    if ('uninstalled' in res && res.uninstalled) {
      app.quit();
    }
    return res;
  });

  // Criação da BrowserWindow Zero-Trust
  const winOpts = createSecureWindowOptions(path.join(CURRENT_DIR, '../preload/preload-bridge.cjs'));
  mainWindow = new BrowserWindow(winOpts);

  const startHidden = process.argv.includes('--watcher') || process.argv.includes('--hidden');
  mainWindow.once('ready-to-show', () => {
    if (!startHidden) {
      mainWindow?.show();
    }
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!validateNavigationUrl(targetUrl, path.resolve(CURRENT_DIR, '..'))) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.on('close', (event) => {
    if (mainWindow) {
      handleWindowCloseEvent(event, mainWindow, isQuitting);
    }
  });

  const rendererHtmlPath = path.join(CURRENT_DIR, '../renderer/index.html');
  await mainWindow.loadFile(rendererHtmlPath);

  // Criação do Ícone e Menu da Tray (Barra de Menu do macOS)
  // Ícone Retina @2x (36x36px -> 18x18pt) com anti-aliasing nativo Apple SF Symbol checkmark.shield
  const trayShieldPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAAXNSR0IArs4c6QAAAGxlWElmTU0AKgAAAAgABAEaAAUAAAABAAAAPgEbAAUAAAABAAAARgEoAAMAAAABAAIAAIdpAAQAAAABAAAATgAAAAAAAACQAAAAAQAAAJAAAAABAAKgAgAEAAAAAQAAACSgAwAEAAAAAQAAACQAAAAAQCQK+gAAAAlwSFlzAAAWJQAAFiUBSVIk8AAAAw5JREFUWAntlluITVEYx4fcJ5GiKZdQM3IZU1MuJbxMFIUHjFLygocZanhAQ4rUCE2exIMnSmlKKIrSeHAp436JxDSYZCZGkfvl96uza3ecc/bZ58yZp/OvX/uy1vftb63vW2vtkpKiijOQ3wz0y8+8pAL7KqiGP3AL7sJr6BM5gFnQCHfgG/xN4jPPV6EepkBB5Azsg2fwC8JBdPNsAK3wIantB89tsB2mQl4aj/VOeAy/IRxEB8/HoAbKINA4bpbBSeiCsI0DcVa3QdiGx2htoMtPCDt8ynMTmLJSiNJIOiwCA++EsC9TXQtZ6z09dfAW9sJ0GAi5agiG8+AwBL6fx3EWjKYBo0FxDCP6GpgD1H9Pqr4DUr0MvbMoc9VQDK1Dg3iQcGIglkJa9U/bkl+DNbYK3JMuQtbLvxABuVfNgF1gutuhA7JSIQKayJfroBws4K3wFbJSVA1l5STUaSz3i2EteHwcBY+TrNWbAbktrAZXpjNyBQ5BLMVJ2Sg874f1MAaSVcOLNeAs3QePmowrivb/FCcgd91NcCJxHR3yNon7WpgNr+BI4solnuIEdAHX98AzqRGWw3AYDAazAtrhPJyBnJSuhvy3MVg3NZex8rdiHZyDSmiCLvDMMlX2PQ3N4AaYSvqyn/IbWcsP6dSiDBwExv5GtIIz5bL+BPZtgZmQScNoNOX2f5GpY3LbzYRRG1fTkqxqXtwGR6nzR7ASojSCDi9Bm0tRncPt1ohGYjpSnfQLeW/gjnQzeHZlkru2G2bgtz5T5+Q268J0OAM9MB/yOfVN+xJwf/JnrwNMXyy5434ER/QFtkApxJUp3w3fQV/W5wLISUux6oagVi5zXwUu9SiZwrlwHQxEH+/ADTQvuapuQDBCZ+s4VECqfcytpBJOgf9TBqPtNSiHXpFFbUF2QjBb1tgecMbcXwxuDhyAINX29ZDdCOn2PJpyVxmmzWBgjlxMQwucBdPrOwN5AwchfMTwWBhNxq3nVRBAEJxXZ85AJkCfaxpf3AFP4CE0QK/VCb6KKs5A7Bn4BzLTxEQuanheAAAAAElFTkSuQmCC';

  const iconSpec = trayIconSpec(process.platform);
  const trayIcon = nativeImage
    .createFromBuffer(Buffer.from(trayShieldPngBase64, 'base64'), { scaleFactor: 2.0 })
    .resize({ width: iconSpec.size, height: iconSpec.size, quality: 'best' });
  if (iconSpec.template) trayIcon.setTemplateImage(true);
  tray = new Tray(trayIcon);
  tray.setToolTip('monBlock — Painel de proteção');
  await refreshTrayMenu();
  // Atualização periódica a cada 30s (ou reativa a mutações IPC) para não sobrecarregar o RunLoop do AppKit
  setInterval(() => void refreshTrayMenu(), 30_000);

  // Camada 3 (ADR-0002): vigia de abas. macOS pelo AppleScript; Windows pelo helper persistente (W5–W8).
  // Boot com o daemon fora: as últimas regras assinadas (B2) em vez de só o padrão "adult".
  let watcherRules = loadRulesSnapshot() ?? createDefaultPersistentState().rules;
  const fetchWatcherState = async (): Promise<WatcherLoopState | null> => {
    const res = await call({ type: 'GET_STATE' });
    if (!('state' in res)) return null;
    saveRulesSnapshot(res.state.rulesSnapshot);
    return { rules: res.state.rules, temporaryGrants: res.state.temporaryGrants };
  };
  if (process.platform === 'darwin') {
    startBrowserWatcherLoop({
      watcher: new MacOSBrowserWatcher({ getRules: () => watcherRules }),
      fetchState: fetchWatcherState,
      onRules: (rules) => (watcherRules = rules),
    });
  } else if (process.platform === 'win32') {
    const helper = new ForegroundHelper({
      // Sem isso a pessoa veria "Proteção ativa" sem saber que a Camada 3 parou (o hosts e as políticas seguem).
      onUnavailable: () =>
        notificationManager.notify({
          id: 'layer3-unavailable',
          title: 'monBlock — vigia de abas desligado',
          body: 'O Windows bloqueou o PowerShell que o monBlock usa para ver as abas. O bloqueio de sites e as políticas dos navegadores continuam ativos.',
          force: true,
        }),
    });
    const stopWatcher = startBrowserWatcherLoop({
      watcher: new WindowsBrowserWatcher({
        adapter: new WindowsBrowserTabAdapter({
          helper,
          openExternal: (url) => shell.openExternal(url),
          defaultBrowser: () => readWindowsDefaultBrowser(),
        }),
        getRules: () => watcherRules,
      }),
      fetchState: fetchWatcherState,
      onRules: (rules) => (watcherRules = rules),
      // CLM/AppLocker: o helper desiste após 3 tentativas e a Camada 3 fica desligada (as Camadas 1/2 seguem).
      isAvailable: () => helper.status() !== 'unavailable',
    });
    app.on('will-quit', () => {
      stopWatcher();
      helper.dispose();
    });
  }

  // Revogação automática de concessões temporárias quando o Mac entra em sleep (RN-APP-04)
  powerMonitor.on('suspend', () => {
    void call({ type: 'REVOKE_GRANTS_ON_SLEEP' }).then(() => refreshTrayMenu());
  });

  app.on('second-instance', (_event, argv) => {
    // A tarefa de vigília (Windows) relança o app com --hidden a cada 5 min só para garantir que ele
    // está rodando: nesse caso a janela não deve aparecer.
    if (argv.includes('--hidden')) return;
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('activate', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('will-quit', () => {
    daemonClient.close();
  });
}

if (typeof process !== 'undefined' && Boolean(process.versions?.electron)) {
  void bootstrapElectronRuntime();
}
