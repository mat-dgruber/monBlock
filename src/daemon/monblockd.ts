/**
 * @file monblockd.ts
 * @description Orquestrador do Daemon Privilegiado (`MonBlockDaemon` — MOD-03 / ADR-0001).
 *
 * Coordena `TripleStateStore`, `PartnerGuard`, `RuleEngine` e `PlatformEnforcer`,
 * processando comandos IPC tipados e retornando respostas estruturadas ou erros
 * compatíveis com a RFC 9457 (`Problem Details for HTTP/IPC APIs`).
 */

import crypto from 'node:crypto';
import os from 'node:os';
import { TelegramPartnerClient, type TelegramTransportAdapter, type TelegramUpdate } from './telegram-client.js';
import { createRequest, decideRequest, expireStale, isSafePermanentDomain, MAX_ALLOWLIST_ENTRIES, MAX_PERMANENT_PER_DAY, type DecisionKind } from './unblock-requests.js';
import { TrustedClock } from './trusted-clock.js';
import {
  canMutateProtectionRule,
  evaluateEmergencyCooldown,
  formatPasswordChecklistMessage,
  generateRecoveryKit,
  hashPartnerPassword,
  validateMasterPassword,
  verifyChallengeToken,
  verifyPartnerPassword,
  type UnlockDuration,
} from '../domain/partner-guard.js';
import {
  evaluateUrlAndTitle,
  sanitizeAndNormalizeUrl,
  validateBatchDomains,
} from '../domain/rule-engine.js';
import { PREDEFINED_CATEGORIES } from '../domain/categories.js';
import type { PlatformEnforcer } from '../enforcers/platform-enforcer.js';
import type {
  CooldownPurpose,
  CooldownState,
  MonBlockPersistentState,
  PartnerCredentials,
  ProtectionRuleset,
  TemporaryGrant,
  TripleStateStore,
} from '../storage/state-store.js';
import { VaultUnavailableError, effectiveCooldownPurpose } from '../storage/state-store.js';

// MARK: - Contratos de Erro RFC 9457 (Problem Details) e Comandos IPC

/** Erro padronizado segundo a RFC 9457 (Problem Details). */
export interface ProblemDetailsResponse {
  type: string;
  title: string;
  status: 400 | 403 | 404 | 409 | 423 | 429 | 500 | 503;
  detail: string;
  instance: string;
}

/** Estado público sanitizado retornado para a UI Electron (Zero vazamento de segredos). */
export interface PublicSanitizedState {
  version: number;
  paired: boolean;
  /** Cofres com falha de E/S: o daemon protege com o último estado bom em memória e não grava (B3). */
  degraded?: boolean;
  /** B2: regras assinadas pelo daemon, para o app usar no boot com o daemon fora (≤ 7 dias). */
  rulesSnapshot?: { payload: string; sig: string };
  rules: ProtectionRuleset;
  cooldown: CooldownState;
  temporaryGrants: TemporaryGrant[];
  updatedAtMs: number;
  tamperLockdown: boolean;
  /** Perfil dos navegadores aprovado? `null` = ainda não verificado ou falha na verificação. */
  browserProfileInstalled: boolean | null;
  /** Bot do Telegram: só se está configurado e o @username (o token nunca atravessa o IPC). */
  bot: { configured: boolean; username?: string };
  partner: {
    paired: boolean;
    telegramChatId?: string;
    remainingRecoveryCodes: number;
  };
}

/** Comandos IPC suportados pelo `MonBlockDaemon`. */
/** Visão do pedido para a página de bloqueio: sem motivo livre, sem credenciais. */
export interface PublicUnblockRequest {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'EXPIRED';
  delivery: 'sent' | 'failed';
  expiresAtMs: number;
  grantMinutes?: number;
  permanent?: boolean;
  /** Só quando a entrega ao Telegram falhou: o código que a pessoa pode usar offline. */
  fallbackChallengeCode?: string;
}

export type DaemonCommand =
  | { type: 'GET_STATE' }
  | { type: 'SET_BOT_TOKEN'; token: string; currentPartnerPassword?: string }
  | { type: 'INITIATE_PAIRING_LINK'; partnerName: string; currentPartnerPassword?: string }
  | { type: 'CREATE_UNBLOCK_REQUEST'; domain: string; reason: string; durationMinutes?: number; ruleLabel?: string; title?: string }
  | { type: 'GET_UNBLOCK_REQUEST'; requestId: string }
  | {
      type: 'INITIATE_PAIRING';
      partnerName: string;
      telegramChatId: string;
      currentPartnerPassword?: string;
    }
  | {
      type: 'CHECK_PAIRING_STATUS';
    }
  | {
      type: 'CANCEL_PAIRING';
    }
  | {
      type: 'PAIR_PARTNER';
      password: string;
      partnerName?: string;
      hmacSecret?: string;
      telegramChatId?: string;
      currentPartnerPassword?: string;
    }
  | {
      type: 'MUTATE_RULES';
      rules: ProtectionRuleset;
      partnerPassword?: string;
      challengeCode?: string;
      token?: string;
    }
  | {
      type: 'VERIFY_OFFLINE_TOKEN';
      challengeCode: string;
      token: string;
      target?: string;
    }
  | {
      type: 'VERIFY_RECOVERY_CODE';
      code: string;
      target?: string;
    }
  | {
      type: 'TRIGGER_EMERGENCY_COOLDOWN';
      purpose?: CooldownPurpose;
    }
  | {
      type: 'CANCEL_EMERGENCY_COOLDOWN';
    }
  | {
      type: 'REVOKE_GRANTS_ON_SLEEP';
    }
  | {
      type: 'UNINSTALL_AUTHORIZED';
      password?: string;
      challengeCode?: string;
      token?: string;
    }
  | {
      /** RN-DAEMON-10: estado lido pelo Electron dos cofres de userland. Não confiável. */
      type: 'MIGRATE_LEGACY_STATE';
      format: 'MBV1' | 'LEGACY_JSON';
      migrationId: string;
      state: unknown;
    };

/** Respostas tipadas de sucesso dos comandos IPC. */
export type DaemonSuccessResponse =
  | { status: 200; state: PublicSanitizedState }
  | {
      status: 200;
      pairingInitiated: true;
      partnerName: string;
      telegramChatId: string;
      expiresAtMs: number;
    }
  | {
      status: 200;
      paired: boolean;
      pending: boolean;
      partnerName?: string;
      telegramChatId?: string;
      error?: string;
    }
  | { status: 200; cancelled: true }
  | { status: 200; paired: true; recoveryCodes: string[] }
  | { status: 200; rules: ProtectionRuleset }
  | {
      status: 200;
      valid: true;
      duration: UnlockDuration;
      grant: TemporaryGrant;
    }
  | {
      status: 200;
      valid: true;
      remainingCodes: number;
      grant: TemporaryGrant;
    }
  | {
      status: 200;
      unlocked: boolean;
      remainingHours: number;
      startedAtMs: number;
      purpose: CooldownPurpose;
    }
  | { status: 200; cancelled: boolean }
  | {
      status: 200;
      revokedCount: number;
      temporaryGrants: TemporaryGrant[];
    }
  | {
      status: 200;
      uninstalled: true;
    }
  | { status: 200; botConfigured: true; botUsername: string }
  | { status: 200; request: PublicUnblockRequest }
  | { status: 200; pairingLink: string; pairingCode: string; partnerName: string; expiresAtMs: number }
  | { status: 200; migrated: true; format: 'MBV1' | 'LEGACY_JSON'; paired: boolean };

export type DaemonResponse = DaemonSuccessResponse | ProblemDetailsResponse;

/** Tipos aceitos na fronteira IPC (RN-DAEMON-04). O `satisfies` + checagem abaixo quebram o build se faltar um. */
export const DAEMON_COMMAND_TYPES = [
  'GET_STATE',
  'SET_BOT_TOKEN',
  'INITIATE_PAIRING_LINK',
  'CREATE_UNBLOCK_REQUEST',
  'GET_UNBLOCK_REQUEST',
  'INITIATE_PAIRING',
  'CHECK_PAIRING_STATUS',
  'CANCEL_PAIRING',
  'PAIR_PARTNER',
  'MUTATE_RULES',
  'VERIFY_OFFLINE_TOKEN',
  'VERIFY_RECOVERY_CODE',
  'TRIGGER_EMERGENCY_COOLDOWN',
  'CANCEL_EMERGENCY_COOLDOWN',
  'REVOKE_GRANTS_ON_SLEEP',
  'UNINSTALL_AUTHORIZED',
  'MIGRATE_LEGACY_STATE',
] as const satisfies ReadonlyArray<DaemonCommand['type']>;
const _allCommandTypesListed: Exclude<DaemonCommand['type'], (typeof DAEMON_COMMAND_TYPES)[number]> extends never
  ? true
  : never = true;
void _allCommandTypesListed;

// MARK: - Utilitário RFC 9457

export function buildProblem(
  status: ProblemDetailsResponse['status'],
  title: string,
  detail: string,
  instance: string
): ProblemDetailsResponse {
  return {
    type: `https://monblock.ccat.local/problems/${status}`,
    title,
    status,
    detail,
    instance,
  };
}

/** Comandos que trazem credencial do Ajudante (contam para o rate limit). `PAIR_PARTNER.password` é a senha nova. */
function carriesPartnerCredential(cmd: DaemonCommand): boolean {
  const c = cmd as unknown as Record<string, unknown>;
  // `partnerPassword` (MUTATE_RULES) também: sem ele as tentativas de senha ficavam fora do limite (review 2026-11-29).
  const keys = ['token', 'code', 'currentPartnerPassword', 'partnerPassword'];
  if (cmd.type !== 'PAIR_PARTNER') keys.push('password');
  return keys.some((k) => typeof c[k] === 'string' && (c[k] as string).length > 0);
}

const KNOWN_CATEGORY_IDS: ReadonlySet<string> = new Set(PREDEFINED_CATEGORIES.map((c) => c.id));

/** Trim + minúsculas + sem vazios + sem duplicadas (ordem preservada). */
const normalizeIdList = (items: readonly string[]): string[] =>
  Array.from(new Set(items.map((s) => s.trim().toLowerCase()).filter(Boolean)));

/**
 * B1 (review 2026-11-29): valida e normaliza a entrada do MUTATE_RULES **antes** da catraca e antes de gravar.
 * A catraca comparava categorias em minúsculas, mas o estado gravava o texto cru: `["ADULT"]` passava e
 * desligava a categoria (os consumidores comparam exato). Ids desconhecidos novos são recusados; os que já
 * estão no estado (lista removida numa atualização) são tolerados para não virar 400 eterno.
 */
function normalizeMutateRules(
  raw: unknown,
  current: ProtectionRuleset
): { ok: true; rules: ProtectionRuleset } | { ok: false; detail: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, detail: '`rules` ausente ou inválido.' };
  const r = raw as Record<string, unknown>;
  const limits = { enabledCategories: [100, 64], blockedDomains: [20_000, 2048], allowlistDomains: [20_000, 2048], keywords: [5_000, 256] } as const;
  for (const [key, [maxItems, maxLen]] of Object.entries(limits)) {
    if (!isStringArray(r[key], maxItems, maxLen)) return { ok: false, detail: `\`${key}\` deve ser uma lista de textos (até ${maxItems}).` };
  }
  if (typeof r.lockIncognito !== 'boolean') return { ok: false, detail: '`lockIncognito` deve ser verdadeiro ou falso.' };
  const categories = normalizeIdList(r.enabledCategories as string[]);
  const tolerated = new Set(normalizeIdList(current.enabledCategories));
  const unknown = categories.filter((c) => !KNOWN_CATEGORY_IDS.has(c) && !tolerated.has(c));
  if (unknown.length > 0) return { ok: false, detail: `Categoria desconhecida: ${unknown.join(', ')}.` };
  return {
    ok: true,
    rules: {
      enabledCategories: categories,
      blockedDomains: r.blockedDomains as string[],
      allowlistDomains: r.allowlistDomains as string[],
      keywords: normalizeIdList(r.keywords as string[]),
      lockIncognito: r.lockIncognito,
    },
  };
}

/** Migração de estados gravados antes da B1: devolve as regras normalizadas, ou null se já estavam. */
function migrateStoredRules(rules: ProtectionRuleset): ProtectionRuleset | null {
  const enabledCategories = normalizeIdList(rules.enabledCategories);
  const keywords = normalizeIdList(rules.keywords);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(enabledCategories, rules.enabledCategories) && same(keywords, rules.keywords)) return null;
  return { ...rules, enabledCategories, keywords };
}

function isStringArray(v: unknown, maxItems: number, maxLen: number): v is string[] {
  return Array.isArray(v) && v.length <= maxItems && v.every((s) => typeof s === 'string' && s.length <= maxLen);
}

/**
 * Valida o estado vindo de userland (RN-DAEMON-10). Só extrai o que pode **endurecer** a proteção
 * (categorias, domínios, palavras) e, se pedido, as credenciais do Ajudante. Allowlist, concessões
 * e cooldown são descartados: afrouxariam ou permitiriam forjar uma espera já cumprida.
 */
function parseLegacyState(
  raw: unknown,
  withCredentials: boolean
): { categories: string[]; domains: string[]; keywords: string[]; credentials?: PartnerCredentials } | null {
  if (!raw || typeof raw !== 'object') return null;
  const { rules, partnerCredentials: c } = raw as { rules?: unknown; partnerCredentials?: unknown };
  if (!rules || typeof rules !== 'object') return null;
  const r = rules as Record<string, unknown>;
  if (
    !isStringArray(r.enabledCategories, 100, 64) ||
    !isStringArray(r.blockedDomains, 10_000, 2048) ||
    !isStringArray(r.keywords, 1_000, 200)
  ) {
    return null;
  }
  // Mesma regra do `normalizeDomainList` do enforcer: quebra de linha descarta a entrada (não é "limpa").
  const domains = r.blockedDomains
    .filter((d) => !/[\r\n]/.test(d))
    .map((d) => sanitizeAndNormalizeUrl(d)?.domain)
    .filter((d): d is string => Boolean(d));
  const parsed = {
    categories: r.enabledCategories.filter((id) => KNOWN_CATEGORY_IDS.has(id)),
    domains,
    keywords: r.keywords.map((k) => k.trim()).filter(Boolean),
  };
  if (!withCredentials || c === undefined || c === null) return parsed;
  const cr = c as Record<string, unknown>;
  const valid =
    typeof cr.passwordHash === 'string' && cr.passwordHash.startsWith('scrypt$') && cr.passwordHash.length <= 512 &&
    typeof cr.salt === 'string' && cr.salt.length <= 256 &&
    typeof cr.hmacSecret === 'string' && cr.hmacSecret.length > 0 && cr.hmacSecret.length <= 512 &&
    isStringArray(cr.recoveryCodeHashes, 10, 512) &&
    isStringArray(cr.usedTokens, 10_000, 512) &&
    (cr.telegramChatId === undefined || (typeof cr.telegramChatId === 'string' && /^-?\d{1,20}$/.test(cr.telegramChatId)));
  if (!valid) return null;
  return {
    ...parsed,
    credentials: {
      passwordHash: cr.passwordHash as string,
      salt: cr.salt as string,
      hmacSecret: cr.hmacSecret as string,
      recoveryCodeHashes: cr.recoveryCodeHashes as string[],
      usedTokens: cr.usedTokens as string[],
      ...(cr.telegramChatId ? { telegramChatId: cr.telegramChatId as string } : {}),
    },
  };
}

function maskTelegramChatId(chatId?: string): string | undefined {
  if (!chatId) return undefined;
  const trimmed = chatId.trim();
  if (trimmed.length <= 4) return '****';
  return `${'*'.repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}

/**
 * Fase 4.1: alvo de uma liberação vinda do IPC. Só um domínio específico e válido; curinga (`*`),
 * vazio ou texto que não vira domínio retornam `null` (o pedido é recusado, nada é consumido).
 */
export function resolveGrantTarget(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed || trimmed.includes('*')) return null;
  return sanitizeAndNormalizeUrl(trimmed)?.domain ?? null;
}

// MARK: - Implementação MonBlockDaemon

export interface PendingPairingState {
  partnerName: string;
  /** Vazio enquanto o Ajudante não abriu o link de convite (`/start <código>`). */
  telegramChatId: string;
  /** Código de uso único do convite por link; só existe no pareamento por link. */
  pairingCode?: string;
  initiatedAtMs: number;
  expiresAtMs: number;
  lastUpdateOffset?: number;
}

export interface MonBlockDaemonOptions {
  store: TripleStateStore;
  enforcer: PlatformEnforcer;
  /** Atalho de teste: relógio em que parede e monotônico coincidem. Produção usa `clock`. */
  nowFn?: () => number;
  clock?: TrustedClock;
  telegramClient?: TelegramPartnerClient;
  /** Transporte do Telegram (testes e `getMe` do token novo). */
  telegramTransport?: TelegramTransportAdapter;
  /** Chamado depois da limpeza autorizada: o entry root dispara o `uninstall.sh` desacoplado. */
  onUninstalled?: () => void;
  /** Checagem do perfil dos navegadores no watchdog (`checkBrowserProfileInstalled` no entry root). */
  checkBrowserProfile?: () => Promise<boolean | null>;
  /** Drift que não vem do enforcer, somado no watchdog (ex.: `ipc:dacl` no Windows, W4). */
  extraDrift?: () => string[];
  /**
   * Fase 4.3: instante do último boot do SO (`Date.now() - os.uptime() * 1000`). Uma lacuna de heartbeat
   * sem boot dentro dela é o serviço parado com o PC ligado, mesmo com `cleanShutdown`.
   */
  osBootTimeMs?: () => number;
  /**
   * B2: assina as regras atuais (sem grants nem segredos) para o app usar no boot com o daemon fora.
   * Vai no `GET_STATE` como `rulesSnapshot`.
   */
  signRulesSnapshot?: (rules: ProtectionRuleset) => { payload: string; sig: string };
}

export class MonBlockDaemon {
  private readonly store: TripleStateStore;
  private readonly enforcer: PlatformEnforcer;
  private readonly clock: TrustedClock;
  private clockRestored = false;
  /** B3: último estado lido ou gravado com sucesso nesta execução (base do modo somente-leitura). */
  private lastGoodState: MonBlockPersistentState | null = null;
  /** B3: cofres com falha de E/S na última leitura; nada é gravado enquanto valer. */
  private degraded = false;
  private lastVaultErrorLogMs = -Infinity;
  /** Fase 5.1: adulteração vista em qualquer leitura (comando ou tick) até o tick avisar o Ajudante. */
  private pendingTamperAlert = false;
  /** Fase 5.4: limpeza da desinstalação em curso; o tick não reaplica as regras. */
  private uninstallPending = false;
  private lastDriftLog = { key: '', atMs: -Infinity };
  /** B3: rate limit (RN-DAEMON-09) em memória, que continua valendo no somente-leitura. */
  private memAuth = { failures: 0, lockedUntilMs: 0 };
  private readonly telegramClient?: TelegramPartnerClient;
  private readonly telegramTransport?: TelegramTransportAdapter;
  private readonly onUninstalled?: () => void;
  private readonly checkBrowserProfile?: () => Promise<boolean | null>;
  private readonly extraDrift?: () => string[];
  private readonly osBootTimeMs: () => number;
  private readonly signRulesSnapshot?: (rules: ProtectionRuleset) => { payload: string; sig: string };
  private browserProfileInstalled: boolean | null = null;
  private profileCheck: Promise<void> | null = null;
  private lastProfileCheckMs = 0;
  private pendingPairing: PendingPairingState | null = null;
  /** `/sair` aguardando `/sair confirmar` (spec RN-SWAP-06). Só em memória: reinício pede de novo. */
  private pendingResignation: { chatId: string; atMs: number } | null = null;
  private isCheckingPairing = false;
  private commandQueue: Promise<unknown> = Promise.resolve();

  constructor(options: MonBlockDaemonOptions) {
    this.store = options.store;
    this.enforcer = options.enforcer;
    this.clock =
      options.clock ??
      new TrustedClock(options.nowFn ? { wallNow: options.nowFn, monoNowMs: options.nowFn } : {});
    this.telegramClient = options.telegramClient;
    this.telegramTransport = options.telegramTransport;
    this.onUninstalled = options.onUninstalled;
    this.checkBrowserProfile = options.checkBrowserProfile;
    this.extraDrift = options.extraDrift;
    this.osBootTimeMs = options.osBootTimeMs ?? (() => Date.now() - os.uptime() * 1000);
    this.signRulesSnapshot = options.signRulesSnapshot;
  }

  /**
   * Sanitiza o estado interno para que `passwordHash`, `salt`, `hmacSecret` e
   * `recoveryCodeHashes` nunca atravessem a fronteira IPC para a UI desprivilegiada.
   */
  private toPublicState(state: MonBlockPersistentState): PublicSanitizedState {
    return {
      version: state.version,
      paired: state.paired,
      ...(this.degraded ? { degraded: true } : {}),
      ...(this.signRulesSnapshot ? { rulesSnapshot: this.signRulesSnapshot(state.rules) } : {}),
      rules: structuredClone(state.rules),
      cooldown: { ...state.cooldown },
      temporaryGrants: state.temporaryGrants.map((g) => ({ ...g })),
      updatedAtMs: state.updatedAtMs,
      tamperLockdown: Boolean(state.tamperLockdown),
      browserProfileInstalled: this.browserProfileInstalled,
      bot: { configured: Boolean(state.telegramBot), ...(state.telegramBot ? { username: state.telegramBot.username } : {}) },
      partner: {
        paired: state.paired,
        telegramChatId: maskTelegramChatId(state.partnerCredentials?.telegramChatId),
        remainingRecoveryCodes: state.partnerCredentials?.recoveryCodeHashes.length ?? 0,
      },
    };
  }

  /**
   * Verifica se uma solicitação de mutação ou desinstalação possui autorização
   * criptográfica válida do Ajudante (senha mestra ou token de desafio-resposta).
   */
  private checkPartnerAuth(
    state: MonBlockPersistentState,
    auth: { password?: string; challengeCode?: string; token?: string; requirePermanentToken?: boolean }
  ): boolean {
    const creds = state.partnerCredentials;
    if (!creds) return false;

    if (auth.password && verifyPartnerPassword(auth.password, creds.passwordHash)) {
      return true;
    }

    if (auth.token && auth.challengeCode) {
      const usedSet = new Set(creds.usedTokens);
      const tokenCheck = verifyChallengeToken({
        secret: creds.hmacSecret,
        challengeCode: auth.challengeCode,
        token: auth.token,
        usedTokens: usedSet,
      });
      if (tokenCheck.valid) {
        if (auth.requirePermanentToken && tokenCheck.duration !== 'permanent') {
          return false;
        }
        creds.usedTokens = Array.from(usedSet);
        return true;
      }
    }

    return false;
  }

  private readonly onServerDate = (date: string): void => this.clock.ingestServerDate(date);
  private firstTick = true;
  private lastPingMs = -Infinity;

  private telegramFor(chatId: string, botToken?: string): TelegramPartnerClient {
    return (
      this.telegramClient ??
      new TelegramPartnerClient({
        pairedChatId: chatId,
        botToken,
        transport: this.telegramTransport,
        onServerDate: this.onServerDate,
      })
    );
  }

  /**
   * Watchdog (a cada 60 s no daemon root): ancora o relógio, reaplica as regras, detecta
   * adulteração e inatividade, grava heartbeat e o snapshot do relógio. Serializado com os comandos.
   */
  public async tick(): Promise<{ drift: string[] }> {
    const next = this.commandQueue.then(
      () => this.runTick(),
      () => this.runTick()
    );
    this.commandQueue = next.catch(() => undefined);
    // Sem await e fora da fila: o `profiles` (até 5 s) não segura comandos nem a subida do socket.
    void this.refreshBrowserProfile();
    return next;
  }

  /** Checa o perfil dos navegadores; chamadas simultâneas compartilham a mesma execução. */
  public refreshBrowserProfile(): Promise<void> {
    if (!this.checkBrowserProfile) return Promise.resolve();
    this.profileCheck ??= (async () => {
      try {
        this.browserProfileInstalled = await this.checkBrowserProfile!();
      } finally {
        this.lastProfileCheckMs = Date.now();
        this.profileCheck = null;
      }
    })();
    return this.profileCheck;
  }

  /** Marca desligamento limpo (`SIGTERM`), para não acusar inatividade no próximo boot. */
  public shutdown(): Promise<void> {
    const next = this.commandQueue.then(
      () => this.markCleanShutdown(),
      () => this.markCleanShutdown()
    );
    this.commandQueue = next.catch(() => undefined);
    return next;
  }

  private markCleanShutdown(): void {
    const { state } = this.loadState();
    if (this.degraded) return;
    this.save({ ...state, cleanShutdown: true });
  }

  private async runTick(): Promise<{ drift: string[] }> {
    if (this.uninstallPending) return { drift: [] }; // fase 5.4: o desinstalador está limpando o sistema
    const { state } = this.loadState();
    if (this.degraded) {
      // B3: cofres com falha de E/S. Protege com o último estado bom (já unido ao fail-closed pelo
      // loadState) e não grava nada: nem heartbeat, nem relógio, nem alertas marcados.
      const now = this.clock.nowForExpiry();
      const grants = state.temporaryGrants.filter((g) => g.expiresAtMs > now);
      const drift = [...(this.enforcer.verifyApplied?.(state.rules, grants) ?? []), ...(await this.applyForTick(state.rules, grants))];
      this.logDrift(drift);
      return { drift };
    }
    const chatId = state.partnerCredentials?.telegramChatId;
    const telegram = chatId ? this.telegramFor(chatId, state.telegramBot?.token) : undefined;
    if (telegram && this.clock.trustedNow() - this.lastPingMs >= 10 * 60_000) {
      await telegram.ping();
      this.lastPingMs = this.clock.trustedNow();
    }
    const trustedNow = this.clock.trustedNow();
    const now = this.clock.nowForExpiry();

    const grants = state.temporaryGrants.filter((g) => g.expiresAtMs > now);
    const drift = [
      ...(this.enforcer.verifyApplied?.(state.rules, grants) ?? []),
      ...(this.extraDrift?.() ?? []),
      ...(await this.applyForTick(state.rules, grants)),
    ];
    this.logDrift(drift);

    const alerts: string[] = [];
    const iso = (ms: number) => new Date(ms).toISOString();
    if (this.firstTick && state.lastHeartbeatMs !== undefined && trustedNow - state.lastHeartbeatMs > 15 * 60_000) {
      // Fase 4.3: desligamento limpo só explica a lacuna se o SO reiniciou dentro dela. Sem boot,
      // alguém parou o serviço com o PC ligado (o SIGTERM do `sc stop` também marca cleanShutdown).
      const rebootedInGap = this.osBootTimeMs() > state.lastHeartbeatMs;
      if (!state.cleanShutdown || !rebootedInGap) {
        alerts.push(
          `⚠️ monBlock ficou inativo de ${iso(state.lastHeartbeatMs)} até ${iso(trustedNow)} (UTC)` +
            (rebootedInGap ? '.' : ', com o computador ligado (o serviço foi parado).')
        );
      }
    }
    let lastCooldownAlert = state.lastCooldownAlert;
    const cooldownStart = state.cooldown.startedAtMs;
    if (state.paired && cooldownStart !== null && cooldownStart !== undefined) {
      const cd = evaluateEmergencyCooldown(new Date(cooldownStart).toISOString(), trustedNow);
      const isNew = lastCooldownAlert?.startedAtMs !== cooldownStart;
      if (!cd.unlocked && (isNew || trustedNow - lastCooldownAlert!.atMs >= 24 * 3600_000)) {
        alerts.push(
          effectiveCooldownPurpose(state.cooldown) === 'swap'
            ? `⏳ Foi iniciada a espera de 72 h para trocar de Ajudante (início ${iso(cooldownStart)} UTC). ` +
                `Faltam ${cd.remainingHours} h. Ao fim, outra pessoa poderá ser pareada no seu lugar. ` +
                `Se não foi combinado, converse com a pessoa.`
            : `⏳ Foi iniciada a espera de 72 h para desinstalar o monBlock sem você (início ${iso(cooldownStart)} UTC). ` +
                `Faltam ${cd.remainingHours} h. Se não foi combinado, converse com a pessoa.`
        );
        lastCooldownAlert = { startedAtMs: cooldownStart, atMs: trustedNow };
      }
    }
    const tamperAlert = this.pendingTamperAlert
      ? '🚨 Os arquivos de estado do monBlock foram alterados por fora e restaurados. Converse com a pessoa.'
      : null;
    if (tamperAlert) alerts.push(tamperAlert);
    const lastDriftAlertMs = state.lastDriftAlertMs;
    const driftAlert =
      drift.length > 0 && (lastDriftAlertMs === undefined || trustedNow - lastDriftAlertMs >= 3600_000)
        ? `⚠️ Arquivos de bloqueio foram alterados e restaurados pelo monBlock: ${drift.join(', ')}`
        : null;
    if (driftAlert) alerts.push(driftAlert);
    this.firstTick = false;

    const saved: MonBlockPersistentState = {
      ...state,
      temporaryGrants: grants,
      lastHeartbeatMs: trustedNow,
      cleanShutdown: false,
      ...(lastCooldownAlert ? { lastCooldownAlert } : {}),
    };
    this.save(saved);
    if (telegram && chatId) {
      let driftSent = false;
      for (const text of alerts) {
        const { ok } = await telegram.sendAlert(text, chatId);
        if (ok && text === driftAlert) driftSent = true;
        if (ok && text === tamperAlert) this.pendingTamperAlert = false;
      }
      // Fase 5.1: o throttle de 1 h só conta a partir de um envio confirmado; falha tenta no próximo tick.
      if (driftSent) this.save({ ...saved, lastDriftAlertMs: trustedNow });
    }
    return { drift };
  }

  /** Persiste o estado junto com o snapshot do relógio confiável. */
  private save(state: MonBlockPersistentState): void {
    if (this.degraded) throw new VaultUnavailableError();
    this.store.save({ ...state, clock: this.clock.snapshot() });
    this.lastGoodState = state;
  }

  /**
   * Enfileira e serializa a execução dos comandos IPC para evitar race conditions em disco.
   */
  public handleCommand(cmd: DaemonCommand): Promise<DaemonResponse> {
    const next = this.commandQueue.then(
      () => this.processCommand(cmd),
      () => this.processCommand(cmd)
    );
    this.commandQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Processa de forma determinística um comando IPC recebido pelo daemon.
   */
  private async processCommand(cmd: DaemonCommand): Promise<DaemonResponse> {
    const hasCredential = carriesPartnerCredential(cmd);
    if (hasCredential) {
      const { state } = this.loadState();
      const lockedUntil = Math.max(state.authLockedUntilMs ?? 0, this.memAuth.lockedUntilMs);
      if (lockedUntil > this.clock.trustedNow()) {
        return buildProblem(
          429,
          'Muitas Tentativas (RN-DAEMON-09)',
          'Credenciais do Ajudante erradas várias vezes seguidas. Aguarde antes de tentar de novo.',
          '/ipc/monblockd/auth'
        );
      }
    }
    let response: DaemonResponse;
    try {
      response = await this.runCommand(cmd);
    } catch (err) {
      if (!(err instanceof VaultUnavailableError)) throw err;
      response = buildProblem(
        503,
        'Proteção em Modo de Segurança',
        'Os cofres do monBlock estão temporariamente ilegíveis; nada foi alterado. Tente de novo em instantes.',
        '/ipc/monblockd/vault'
      );
    }
    if (hasCredential) this.recordAuthAttempt(response.status === 403);
    return response;
  }

  private toPublicRequest(r: import('./unblock-requests.js').UnblockRequest): PublicUnblockRequest {
    return {
      id: r.id,
      status: r.status,
      delivery: r.delivery,
      expiresAtMs: r.expiresAtMs,
      ...(r.grantMinutes ? { grantMinutes: r.grantMinutes } : {}),
      ...(r.permanent ? { permanent: true } : {}),
      ...(r.delivery === 'failed' && r.challengeCode && r.status === 'PENDING' ? { fallbackChallengeCode: r.challengeCode } : {}),
    };
  }

  /** Executa `fn` na mesma fila serializada dos comandos IPC e do watchdog (sem corrida com `runTick`). */
  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.commandQueue.then(fn, fn);
    this.commandQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Um ciclo do broker do Telegram: lê os updates FORA da fila (o long poll pode durar 25 s) e processa
   * cada um DENTRO dela. Só roda com bot e Ajudante pareado e sem convite pendente (um único leitor).
   */
  public async pollTelegramOnce(timeoutSec = 25): Promise<'idle' | 'ok' | 'error'> {
    const { state } = this.loadState();
    const chatId = state.partnerCredentials?.telegramChatId;
    if (!state.paired || !chatId || !state.telegramBot || this.pendingPairing) return 'idle';
    const botId = state.telegramBot.token.split(':')[0] ?? '';
    const offset = state.telegramOffset?.botId === botId ? state.telegramOffset.offset : undefined;
    const res = await this.telegramFor(chatId, state.telegramBot.token).pollUpdates({ offset, timeoutSec });
    if (!res.ok) return 'error';
    for (const update of res.updates) {
      await this.runExclusive(() => this.handleTelegramUpdate(update));
    }
    return 'ok';
  }

  /**
   * Trata um update (dentro da fila). A decisão do pedido, a concessão e o novo offset vão no MESMO `save`:
   * se o daemon cair antes, o Telegram reenvia o update; se cair depois, nada se perde.
   */
  public async handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
    const { state } = this.loadState();
    const chatId = state.partnerCredentials?.telegramChatId;
    const bot = state.telegramBot;
    if (!chatId || !bot) return;
    const now = this.clock.nowForExpiry();
    const client = this.telegramFor(chatId, bot.token);
    const botId = bot.token.split(':')[0] ?? '';
    const offsetState = { botId, offset: update.update_id + 1 };

    const cb = update.callback_query;
    if (!cb?.data || !cb.message) {
      const msg = update.message;
      if (msg?.text) {
        const candidateChatId = String(msg.chat?.id ?? '').trim();
        const candidateBuf = Buffer.from(candidateChatId, 'utf8');
        const targetBuf = Buffer.from(chatId.trim(), 'utf8');
        const isAuthorized =
          candidateChatId.length > 0 &&
          candidateBuf.length === targetBuf.length &&
          crypto.timingSafeEqual(candidateBuf, targetBuf);

        // /sair só em chat privado: num grupo pareado qualquer membro (inclusive a pessoa protegida) tiraria o Ajudante.
        const isResign = /^\/sair(?:@\S+)?(?:\s|$)/i.test(msg.text.trim());
        if (isAuthorized && !(isResign && msg.chat?.type !== 'private')) {
          await this.handleTelegramCommand(msg.text.trim(), client, chatId, now, offsetState, state);
          return;
        }
      }
      this.save({ ...state, telegramOffset: offsetState });
      return;
    }

    // Só vale o Ajudante pareado: o chat E quem tocou o botão precisam coincidir (em grupo, `from.id` ≠ chat).
    const verified = client.parseAndVerifyCallback({ chatId: String(cb.message.chat.id), callbackData: cb.data });
    if (!verified.authorized || String(cb.from.id) !== chatId || !verified.requestId) {
      await client.answerCallbackQuery(cb.id, 'Você não pode responder a este pedido.');
      this.save({ ...state, telegramOffset: offsetState });
      return;
    }

    const kindOf: Record<string, DecisionKind> = {
      '15M': 'APPROVE_15M',
      '60M': 'APPROVE_60M',
      PERMANENT: 'ASK_PERMANENT',
      CONFIRM_PERMANENT: 'APPROVE_PERMANENT',
      CANCEL: 'DENY',
      DENY: 'DENY',
    };
    const kind = verified.decision ? kindOf[verified.decision] : undefined;
    const outcome = kind ? decideRequest(state.unblockRequests ?? [], verified.requestId, kind, now) : ({ kind: 'unknown' } as const);
    const chatStr = String(cb.message.chat.id);
    const msgId = cb.message.message_id;

    // 1º toque em "Permanente": só pergunta de novo. Nada é liberado.
    if (outcome.kind === 'applied' && kind === 'ASK_PERMANENT') {
      this.save({ ...state, unblockRequests: outcome.requests, telegramOffset: offsetState });
      await client.answerCallbackQuery(cb.id, 'Confirme para liberar para sempre.');
      await client.editMessageText(
        chatStr,
        msgId,
        `Tem certeza? Isto libera ${outcome.request.domain} (e os subdomínios) para sempre. Para desfazer, será preciso a senha do Ajudante.`,
        [[
          { text: 'Sim, liberar para sempre', callback_data: `confirm_permanent:${outcome.request.id}` },
          { text: 'Cancelar', callback_data: `cancel:${outcome.request.id}` },
        ]]
      );
      return;
    }

    if (outcome.kind !== 'applied') {
      const text =
        outcome.kind === 'expired'
          ? 'Este pedido expirou.'
          : outcome.kind === 'already-decided'
            ? 'Este pedido já foi respondido.'
            : outcome.kind === 'not-confirmed'
              ? 'Toque em "Liberar permanente" primeiro.'
              : 'Não encontrei este pedido.';
      await client.answerCallbackQuery(cb.id, text);
      await client.editMessageText(String(cb.message.chat.id), cb.message.message_id, `${text}`);
      this.save({ ...state, telegramOffset: offsetState });
      return;
    }

    const grants = [...state.temporaryGrants];
    if (outcome.request.status === 'APPROVED' && outcome.request.grantMinutes) {
      grants.push({ target: outcome.request.domain, expiresAtMs: now + outcome.request.grantMinutes * 60_000 });
    }
    let rules = state.rules;
    let releases = state.permanentReleases ?? [];
    if (outcome.request.permanent) {
      const recent = releases.filter((x) => now - x.atMs < 24 * 3600_000).length;
      const domain = outcome.request.domain;
      const refuse = !isSafePermanentDomain(domain)
        ? 'Este endereço não pode ser liberado para sempre.'
        : recent >= MAX_PERMANENT_PER_DAY
          ? 'Limite de liberações permanentes por dia atingido.'
          : state.rules.allowlistDomains.length >= MAX_ALLOWLIST_ENTRIES
            ? 'A lista de endereços liberados está cheia.'
            : null;
      if (refuse) {
        const denied = { ...outcome.request, status: 'DENIED' as const, permanent: false };
        this.save({ ...state, unblockRequests: outcome.requests.map((r) => (r.id === denied.id ? denied : r)), telegramOffset: offsetState });
        await client.answerCallbackQuery(cb.id, refuse);
        await client.editMessageText(chatStr, msgId, `${refuse} (${domain})`);
        return;
      }
      if (!rules.allowlistDomains.includes(domain)) rules = { ...rules, allowlistDomains: [...rules.allowlistDomains, domain] };
      releases = [...releases, { domain, requestId: outcome.request.id, atMs: now }];
    }
    const next: MonBlockPersistentState = {
      ...state,
      rules,
      permanentReleases: releases,
      unblockRequests: outcome.requests,
      temporaryGrants: grants,
      telegramOffset: offsetState,
      updatedAtMs: now,
    };
    this.save(next);
    await this.enforcer.applyWebRules(next.rules, next.temporaryGrants);

    const done =
      outcome.request.permanent
        ? `Liberado para sempre: ${outcome.request.domain}`
        : outcome.request.status === 'APPROVED'
        ? `Liberado por ${outcome.request.grantMinutes === 60 ? '1 hora' : '15 minutos'}: ${outcome.request.domain}`
        : `Pedido negado: ${outcome.request.domain}`;
    await client.answerCallbackQuery(cb.id, done);
    await client.editMessageText(String(cb.message.chat.id), cb.message.message_id, done);
  }

  /**
   * Processa comandos de texto enviados pelo Ajudante pareado no Telegram.
   */
  private async handleTelegramCommand(
    rawText: string,
    client: TelegramPartnerClient,
    chatId: string,
    now: number,
    offsetState: { botId: string; offset: number },
    state: MonBlockPersistentState
  ): Promise<void> {
    const parts = rawText.split(/\s+/);
    const cmd = parts[0]?.toLowerCase().replace(/@.+$/, '');
    const arg1 = parts[1]?.trim() ?? '';
    const arg2 = parts[2]?.trim() ?? '';

    if (cmd === '/ajuda' || cmd === '/help' || cmd === '/start') {
      const text =
        '🛡️ Comandos do Guardião monBlock:\n\n' +
        '• /status — Consulta o estado da proteção, categorias e concessões\n' +
        '• /bloquear <site ou termo> — Adiciona um bloqueio imediatamente\n' +
        '• /liberar <site> [15m|60m] — Concede liberação temporária (padrão 15 min)\n' +
        '• /revogar <site> — Cancela imediatamente uma concessão temporária ativa\n' +
        '• /sair — Deixar de ser o Ajudante (pede confirmação)\n' +
        '• /ajuda — Exibe esta lista de comandos';
      this.save({ ...state, telegramOffset: offsetState });
      await client.sendMessage(text, { chatId });
      return;
    }

    if (cmd === '/status') {
      const activeGrants = state.temporaryGrants.filter((g) => g.expiresAtMs > now);
      const grantsSummary =
        activeGrants.length === 0
          ? 'nenhuma'
          : activeGrants
              .map((g) => {
                const mins = Math.max(1, Math.ceil((g.expiresAtMs - now) / 60_000));
                return `${g.target} (${mins}m restantes)`;
              })
              .join(', ');

      const statusText =
        '🛡️ Estado da Proteção monBlock:\n\n' +
        `• Estado: ${state.tamperLockdown ? 'Modo de segurança (adulteração detectada)' : 'Proteção ativa'}\n` +
        `• Categorias ativas (${state.rules.enabledCategories.length}): ${state.rules.enabledCategories.join(', ') || 'nenhuma'}\n` +
        `• Domínios customizados: ${state.rules.blockedDomains.length}\n` +
        `• Palavras-chave: ${state.rules.keywords.length}\n` +
        `• Pausas temporárias: ${grantsSummary}`;

      this.save({ ...state, telegramOffset: offsetState });
      await client.sendMessage(statusText, { chatId });
      return;
    }

    if (cmd === '/bloquear') {
      if (!arg1) {
        this.save({ ...state, telegramOffset: offsetState });
        await client.sendMessage('Uso: /bloquear <site ou palavra>\nExemplo: /bloquear cassino.com ou /bloquear tigrinho', { chatId });
        return;
      }

      let rules = { ...state.rules };
      const isDomain = arg1.includes('.') || /^[a-z0-9-]+$/i.test(arg1);
      const normDomain = sanitizeAndNormalizeUrl(arg1)?.domain ?? (arg1.includes('.') ? arg1.toLowerCase() : null);

      if (normDomain) {
        if (!rules.blockedDomains.includes(normDomain)) {
          rules = { ...rules, blockedDomains: [...rules.blockedDomains, normDomain] };
        }
      } else {
        const term = arg1.toLowerCase();
        if (!rules.keywords.includes(term)) {
          rules = { ...rules, keywords: [...rules.keywords, term] };
        }
      }

      const nextState = { ...state, rules, updatedAtMs: now, telegramOffset: offsetState };
      this.save(nextState);
      await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);
      await client.sendMessage(`🔒 Bloqueio aplicado com sucesso: ${normDomain || arg1.toLowerCase()}`, { chatId });
      return;
    }

    if (cmd === '/liberar') {
      if (!arg1) {
        this.save({ ...state, telegramOffset: offsetState });
        await client.sendMessage('Uso: /liberar <site> [15m|60m]\nExemplo: /liberar site.com 15m', { chatId });
        return;
      }

      const normDomain = sanitizeAndNormalizeUrl(arg1)?.domain ?? arg1.toLowerCase();
      const durationMins = arg2 === '60m' || arg2 === '60' ? 60 : 15;
      const grant: TemporaryGrant = {
        target: normDomain,
        expiresAtMs: now + durationMins * 60_000,
      };

      const grants = [...state.temporaryGrants.filter((g) => g.expiresAtMs > now && g.target !== normDomain), grant];
      const nextState = { ...state, temporaryGrants: grants, updatedAtMs: now, telegramOffset: offsetState };
      this.save(nextState);
      await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);
      await client.sendMessage(`🔓 Domínio liberado por ${durationMins} minutos: ${normDomain}`, { chatId });
      return;
    }

    if (cmd === '/revogar') {
      if (!arg1) {
        this.save({ ...state, telegramOffset: offsetState });
        await client.sendMessage('Uso: /revogar <site>\nExemplo: /revogar site.com', { chatId });
        return;
      }

      const target = arg1.toLowerCase();
      const grants = state.temporaryGrants.filter((g) => g.target.toLowerCase() !== target && !g.target.toLowerCase().includes(target));
      const nextState = { ...state, temporaryGrants: grants, updatedAtMs: now, telegramOffset: offsetState };
      this.save(nextState);
      await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);
      await client.sendMessage(`🔒 Concessão revogada para: ${arg1}`, { chatId });
      return;
    }

    if (cmd === '/sair') {
      // ponytail: janela de 10 min com o relógio de expiração; o chatId já foi autenticado pelo chamador.
      const pending = this.pendingResignation;
      const confirmed =
        arg1.toLowerCase() === 'confirmar' && pending?.chatId === chatId && now - pending.atMs <= 600_000;
      if (!confirmed) {
        this.pendingResignation = arg1 ? null : { chatId, atMs: now };
        this.save({ ...state, telegramOffset: offsetState });
        if (!arg1) {
          await client.sendMessage(
            'Tem certeza? Você deixará de ser o Ajudante e não receberá mais avisos. As regras da pessoa continuam travadas. ' +
              'Envie /sair confirmar em até 10 minutos.',
            { chatId }
          );
        }
        return;
      }
      this.pendingResignation = null;
      // Sem credenciais, reduções continuam negadas (a catraca não afrouxa); regras e espera em curso ficam.
      this.save({
        ...state,
        version: state.version + 1,
        paired: false,
        partnerCredentials: undefined,
        telegramOffset: offsetState,
        updatedAtMs: now,
      });
      this.store.writeTombstone({ pairedAtMs: this.clock.trustedNow(), resigned: true });
      await client.sendMessage('Pronto. Você não é mais o Ajudante.', { chatId });
      return;
    }

    // Comando não reconhecido ou mensagem de texto avulsa
    this.save({ ...state, telegramOffset: offsetState });
    if (cmd.startsWith('/')) {
      await client.sendMessage('Comando não reconhecido. Digite /ajuda para ver os comandos disponíveis.', { chatId });
    }
  }

  /** Carrega e reconcilia os cofres; na primeira leitura, retoma o relógio persistido. */
  private loadState(): ReturnType<TripleStateStore['loadAndReconcile']> {
    const reconciled = this.store.loadAndReconcile();
    if (reconciled.ioError) {
      // B3: não marca o relógio como restaurado, não migra, não grava. Usa o último estado bom desta
      // execução (ou o que foi lido) unido ao fail-closed (adult + lockIncognito).
      this.degraded = true;
      if (Date.now() - this.lastVaultErrorLogMs >= 10 * 60_000) {
        console.error(JSON.stringify({ level: 'error', event: 'vault.io_error', at: new Date().toISOString() }));
        this.lastVaultErrorLogMs = Date.now();
      }
      const base = this.lastGoodState ?? reconciled.state;
      const categories = base.rules.enabledCategories.includes('adult') ? base.rules.enabledCategories : ['adult', ...base.rules.enabledCategories];
      reconciled.state = { ...base, rules: { ...base.rules, enabledCategories: categories, lockIncognito: true } };
      return reconciled;
    }
    this.degraded = false;
    if (!this.clockRestored) {
      if (reconciled.state.clock) this.clock.restore(reconciled.state.clock);
      this.clockRestored = true;
      // B1: estados gravados antes da normalização (ex.: "ADULT") são corrigidos uma vez, na subida.
      const migrated = migrateStoredRules(reconciled.state.rules);
      if (migrated) {
        reconciled.state = { ...reconciled.state, rules: migrated };
        this.save(reconciled.state);
      }
    }
    if (reconciled.tamperDetected) this.pendingTamperAlert = true;
    this.lastGoodState = reconciled.state;
    return reconciled;
  }

  /** Fase 5.1: falha ao aplicar as regras no tick vira drift (alerta) em vez de abortar o watchdog. */
  private async applyForTick(rules: MonBlockPersistentState['rules'], grants: MonBlockPersistentState['temporaryGrants']): Promise<string[]> {
    try {
      await this.enforcer.applyWebRules(rules, grants);
      return [];
    } catch (err) {
      return [`apply:${(err as Error)?.message ?? String(err)}`];
    }
  }

  /** Drift sempre em WARN; o mesmo conjunto repetido só volta ao log a cada 10 min. */
  private logDrift(drift: string[]): void {
    if (drift.length === 0) return;
    const key = drift.join('|');
    if (key === this.lastDriftLog.key && Date.now() - this.lastDriftLog.atMs < 10 * 60_000) return;
    this.lastDriftLog = { key, atMs: Date.now() };
    console.warn(JSON.stringify({ level: 'warn', event: 'watchdog.drift', drift, at: new Date().toISOString() }));
  }

  /** RN-DAEMON-09: após 5 falhas, espera `min(2^(n-5) min, 24 h)` no tempo confiável. */
  private recordAuthAttempt(failed: boolean): void {
    // Contador em memória sempre (vale também no somente-leitura, B3); o persistido segue quando dá.
    if (failed) {
      this.memAuth.failures += 1;
      if (this.memAuth.failures >= 5) {
        this.memAuth.lockedUntilMs = this.clock.trustedNow() + Math.min(2 ** (this.memAuth.failures - 5) * 60_000, 24 * 3600_000);
      }
    } else {
      this.memAuth = { failures: 0, lockedUntilMs: 0 };
    }
    const { state } = this.loadState();
    if (this.degraded) return;
    if (failed) {
      const failures = (state.authFailures ?? 0) + 1;
      const lockedUntil =
        failures >= 5
          ? this.clock.trustedNow() + Math.min(2 ** (failures - 5) * 60_000, 24 * 3600_000)
          : state.authLockedUntilMs;
      this.save({ ...state, authFailures: failures, authLockedUntilMs: lockedUntil });
    } else if (state.authFailures) {
      this.save({ ...state, authFailures: 0, authLockedUntilMs: undefined });
    }
  }

  /**
   * RN-DAEMON-07 (D1-B): com tombstone e sem credenciais (cofres perdidos), só o Ajudante
   * anterior (mesmo chatId, provado ao responder pelo Telegram) ou 72h de cooldown liberam.
   */
  /** Despedida ao Ajudante substituído (spec RN-SWAP-05). Melhor esforço: a troca não depende do envio. */
  private async notifyFormerPartner(oldChatId: string | undefined, newChatId: string | undefined, botToken?: string): Promise<void> {
    if (!oldChatId || oldChatId === newChatId) return;
    try {
      await this.telegramFor(oldChatId, botToken).sendAlert('Você deixou de ser o Ajudante no monBlock.', oldChatId);
    } catch (err) {
      console.warn(JSON.stringify({ level: 'warn', event: 'partner.farewell_failed', err: (err as Error)?.message ?? String(err) }));
    }
  }

  /** A espera do motivo pedido terminou (72 h confiáveis)? Estados sem `purpose` contam como `uninstall`. */
  private cooldownUnlockedFor(state: MonBlockPersistentState, trustedNow: number, purpose: CooldownPurpose): boolean {
    const startedAtMs = state.cooldown.startedAtMs;
    if (startedAtMs === null || effectiveCooldownPurpose(state.cooldown) !== purpose) return false;
    return evaluateEmergencyCooldown(new Date(startedAtMs).toISOString(), trustedNow).unlocked;
  }

  private repairingGate(
    state: MonBlockPersistentState,
    trustedNow: number,
    telegramChatId: string | undefined,
    instance: string
  ): ProblemDetailsResponse | null {
    if (state.partnerCredentials) return null;
    const tombstone = this.store.readTombstone();
    if (!tombstone || tombstone.resigned) return null;
    if (telegramChatId && tombstone.telegramChatId === telegramChatId) return null;
    const startedAtMs = state.cooldown.startedAtMs;
    if (
      startedAtMs !== null &&
      evaluateEmergencyCooldown(new Date(startedAtMs).toISOString(), trustedNow).unlocked
    ) {
      return null;
    }
    return buildProblem(
      423,
      'Re-pareamento Bloqueado (RN-DAEMON-07)',
      'Os dados do Ajudante anterior sumiram. Re-pareie com o mesmo Ajudante pelo Telegram ou conclua o cooldown de 72 horas.',
      instance
    );
  }

  private async runCommand(cmd: DaemonCommand): Promise<DaemonResponse> {
    const reconciled = this.loadState();
    const { state } = reconciled;
    // `now` (expiração, updatedAtMs) nunca recua; `trustedNow` (cooldown) ignora a parede.
    const now = this.clock.nowForExpiry();
    const trustedNow = this.clock.trustedNow();

    const activeGrants = state.temporaryGrants.filter((g) => g.expiresAtMs > now);
    const grantsExpired = activeGrants.length !== state.temporaryGrants.length;
    if (grantsExpired) {
      state.temporaryGrants = activeGrants;
      state.updatedAtMs = now;
      this.save(state);
    }
    if ((grantsExpired || reconciled.tamperDetected) && !this.uninstallPending) {
      await this.enforcer.applyWebRules(state.rules, state.temporaryGrants);
    }

    switch (cmd.type) {
      case 'GET_STATE': {
        // Enquanto o perfil não estiver confirmado, a UI (que consulta a cada 15 s) vê a aprovação sem
        // esperar o watchdog de 60 s. ponytail: throttle de 10 s para não rodar `profiles` a cada consulta.
        if (this.browserProfileInstalled !== true && Date.now() - this.lastProfileCheckMs > 10_000) {
          void this.refreshBrowserProfile();
        }
        return {
          status: 200,
          state: this.toPublicState(state),
        };
      }

      case 'SET_BOT_TOKEN': {
        const token = typeof cmd.token === 'string' ? cmd.token.trim() : '';
        // Formato do BotFather: <id numérico>:<35 caracteres>. Valida antes de qualquer chamada de rede.
        if (!/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(token)) {
          return buildProblem(
            400,
            'Token do bot inválido',
            'Cole o token completo que o @BotFather enviou (algo como 123456789:ABC…).',
            '/ipc/monblockd/set-bot-token'
          );
        }
        // Trocar o bot depois do pareamento é adulterável (desvia as mensagens): exige a senha do Ajudante.
        if (state.paired && state.partnerCredentials) {
          const authorized =
            Boolean(cmd.currentPartnerPassword) &&
            verifyPartnerPassword(cmd.currentPartnerPassword!, state.partnerCredentials.passwordHash);
          if (!authorized) {
            return buildProblem(
              403,
              'Troca de bot não autorizada',
              'Com um Ajudante pareado, trocar o bot exige a senha atual do Ajudante.',
              '/ipc/monblockd/set-bot-token'
            );
          }
        }
        const probe = new TelegramPartnerClient({
          botToken: token,
          pairedChatId: '',
          transport: this.telegramTransport,
          onServerDate: this.onServerDate,
        });
        const me = await probe.getMe();
        if (!me.ok || !me.username) {
          return buildProblem(
            400,
            'Não foi possível validar o bot',
            'O Telegram não reconheceu esse token (ou está inacessível). Confira o token e tente de novo.',
            '/ipc/monblockd/set-bot-token'
          );
        }
        this.save({ ...state, telegramBot: { token, username: me.username, setAtMs: now }, updatedAtMs: now });
        return { status: 200, botConfigured: true, botUsername: me.username };
      }

      case 'INITIATE_PAIRING': {
        const partnerName = cmd.partnerName?.trim();
        const telegramChatId = cmd.telegramChatId?.trim();
        if (!partnerName || !telegramChatId) {
          return buildProblem(
            400,
            'Dados de Pareamento Inválidos',
            'Informe o Nome do Ajudante e o Chat ID do Telegram.',
            '/ipc/monblockd/initiate-pairing'
          );
        }

        if (state.paired && state.partnerCredentials) {
          const authorized =
            Boolean(cmd.currentPartnerPassword) &&
            verifyPartnerPassword(
              cmd.currentPartnerPassword!,
              state.partnerCredentials.passwordHash
            );
          if (!authorized && !this.cooldownUnlockedFor(state, trustedNow, 'swap')) {
            return buildProblem(
              403,
              'Pareamento Já Ativo (INV-RATCHET-01)',
              'O sistema já possui um Ajudante vinculado. Substituir o pareamento exige a senha atual do Ajudante.',
              '/ipc/monblockd/initiate-pairing'
            );
          }
        }

        const initiateGate = this.repairingGate(
          state,
          trustedNow,
          telegramChatId,
          '/ipc/monblockd/initiate-pairing'
        );
        if (initiateGate) return initiateGate;

        const expiresAtMs = now + 15 * 60 * 1000;
        this.pendingPairing = {
          partnerName,
          telegramChatId,
          initiatedAtMs: now,
          expiresAtMs,
        };

        const client = this.telegramFor(telegramChatId, state.telegramBot?.token);
        await client.sendPairingInvitation({
          partnerName,
          chatId: telegramChatId,
        });

        return {
          status: 200,
          pairingInitiated: true,
          partnerName,
          telegramChatId,
          expiresAtMs,
        };
      }

      case 'CREATE_UNBLOCK_REQUEST': {
        const instance = '/ipc/monblockd/create-unblock-request';
        const chatId = state.partnerCredentials?.telegramChatId;
        if (!state.paired || !chatId || !state.telegramBot) {
          return buildProblem(
            503,
            'Pedido não enviado',
            'Ainda não há um Ajudante pareado para receber o pedido. Nada foi enviado.',
            instance
          );
        }
        const normalized = sanitizeAndNormalizeUrl(cmd.domain ?? '');
        if (!normalized) {
          return buildProblem(400, 'Endereço inválido', 'Não foi possível entender o endereço do pedido.', instance);
        }
        const challengeCode = `MB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const created = createRequest(
          state.unblockRequests ?? [],
          {
            domain: normalized.domain,
            reason: cmd.reason ?? '',
            // Fase 4.5: o rótulo que o Ajudante lê vem das regras do daemon, nunca do texto do app.
            ruleLabel:
              evaluateUrlAndTitle({ url: normalized.cleanUrl, title: cmd.title ?? '', state: state.rules }).ruleLabel ??
              'Regra do monBlock',
            requestedMinutes: cmd.durationMinutes ?? 15,
            challengeCode,
          },
          now
        );
        if (!created.ok) {
          return buildProblem(created.status, created.status === 429 ? 'Pedido recusado por ora' : 'Pedido inválido', created.detail, instance);
        }
        // O pedido é gravado ANTES do envio: se o daemon cair no meio, o Ajudante não responde a um id desconhecido.
        this.save({ ...state, unblockRequests: created.requests, updatedAtMs: now });
        const delivery = await this.telegramFor(chatId, state.telegramBot.token).sendUnblockRequest({
          requestId: created.request.id,
          url: normalized.cleanUrl,
          title: cmd.title ?? '',
          ruleLabel: created.request.ruleLabel,
          userReason: created.request.reason,
          challengeCode,
          requestedMinutes: created.request.requestedMinutes,
        });
        const finalRequest = { ...created.request, delivery: delivery.delivered ? ('sent' as const) : ('failed' as const) };
        const { state: fresh } = this.loadState();
        this.save({
          ...fresh,
          unblockRequests: (fresh.unblockRequests ?? created.requests).map((r) => (r.id === finalRequest.id ? finalRequest : r)),
          updatedAtMs: now,
        });
        return { status: 200, request: this.toPublicRequest(finalRequest) };
      }

      case 'GET_UNBLOCK_REQUEST': {
        const request = expireStale(state.unblockRequests ?? [], now).find((r) => r.id === cmd.requestId);
        if (!request) {
          return buildProblem(404, 'Pedido não encontrado', 'Esse pedido não existe ou já foi limpo.', '/ipc/monblockd/get-unblock-request');
        }
        return { status: 200, request: this.toPublicRequest(request) };
      }

      case 'INITIATE_PAIRING_LINK': {
        const partnerName = cmd.partnerName?.trim();
        if (!partnerName) {
          return buildProblem(400, 'Nome do Ajudante ausente', 'Informe o nome do Ajudante.', '/ipc/monblockd/initiate-pairing-link');
        }
        if (!state.telegramBot) {
          return buildProblem(
            400,
            'Bot do Telegram não conectado',
            'Conecte o seu bot do Telegram antes de convidar o Ajudante.',
            '/ipc/monblockd/initiate-pairing-link'
          );
        }
        if (state.paired && state.partnerCredentials) {
          const authorized =
            Boolean(cmd.currentPartnerPassword) &&
            verifyPartnerPassword(cmd.currentPartnerPassword!, state.partnerCredentials.passwordHash);
          if (!authorized && !this.cooldownUnlockedFor(state, trustedNow, 'swap')) {
            return buildProblem(
              403,
              'Pareamento Já Ativo (INV-RATCHET-01)',
              'O sistema já possui um Ajudante vinculado. Substituir o pareamento exige a senha atual do Ajudante.',
              '/ipc/monblockd/initiate-pairing-link'
            );
          }
        }
        const linkGate = this.repairingGate(state, trustedNow, undefined, '/ipc/monblockd/initiate-pairing-link');
        if (linkGate) return linkGate;

        // Código de uso único e vida curta: quem abrir o link primeiro e apresentar o código vira o Ajudante.
        const pairingCode = crypto.randomBytes(8).toString('base64url');
        const expiresAtMs = now + 15 * 60 * 1000;
        this.pendingPairing = { partnerName, telegramChatId: '', pairingCode, initiatedAtMs: now, expiresAtMs };
        return {
          status: 200,
          pairingLink: `https://t.me/${state.telegramBot.username}?start=${pairingCode}`,
          pairingCode,
          partnerName,
          expiresAtMs,
        };
      }

      case 'CHECK_PAIRING_STATUS': {
        if (!this.pendingPairing) {
          return {
            status: 200,
            paired: state.paired,
            pending: false,
            partnerName: state.paired ? 'Pareado' : undefined,
            telegramChatId: maskTelegramChatId(state.partnerCredentials?.telegramChatId),
          };
        }

        if (this.isCheckingPairing) {
          return {
            status: 200,
            paired: state.paired,
            pending: true,
            partnerName: this.pendingPairing.partnerName,
            telegramChatId: maskTelegramChatId(this.pendingPairing.telegramChatId),
          };
        }

        if (now > this.pendingPairing.expiresAtMs) {
          const expiredPartner = this.pendingPairing.partnerName;
          this.pendingPairing = null;
          return {
            status: 200,
            paired: state.paired,
            pending: false,
            error: `O convite para ${expiredPartner} expirou após 15 minutos sem resposta.`,
          };
        }

        this.isCheckingPairing = true;
        try {
          const client = this.telegramFor(this.pendingPairing.telegramChatId, state.telegramBot?.token);

          const pollRes = await client.pollUpdates({
            offset: this.pendingPairing.lastUpdateOffset,
            timeoutSec: 0,
          });

          if (pollRes.ok && pollRes.updates.length > 0) {
            for (const update of pollRes.updates) {
              this.pendingPairing.lastUpdateOffset = Math.max(
                this.pendingPairing.lastUpdateOffset ?? 0,
                update.update_id + 1
              );

              // Durante o convite este poll é o único leitor do bot: o que vem do Ajudante atual (/sair, /bloquear,
              // botões de pedido) segue o caminho normal em vez de ser confirmado no Telegram e descartado.
              const fromChatId = String(update.message?.chat?.id ?? update.callback_query?.message?.chat?.id ?? '');
              const currentChatId = state.partnerCredentials?.telegramChatId;
              if (currentChatId && fromChatId === currentChatId && fromChatId !== this.pendingPairing.telegramChatId) {
                await this.handleTelegramUpdate(update);
                continue;
              }

              // Pareamento por link: o primeiro `/start <código>` válido, em chat privado, vira o Ajudante.
              if (this.pendingPairing.pairingCode && !this.pendingPairing.telegramChatId) {
                const start = /^\/start\s+(\S+)$/.exec(update.message?.text?.trim() ?? '');
                const msg = update.message;
                if (start && msg && msg.chat.type === 'private') {
                  const given = Buffer.from(start[1]!, 'utf8');
                  const wanted = Buffer.from(this.pendingPairing.pairingCode, 'utf8');
                  if (given.length === wanted.length && crypto.timingSafeEqual(given, wanted)) {
                    this.pendingPairing.telegramChatId = String(msg.chat.id);
                    this.pendingPairing.pairingCode = undefined; // uso único
                    await client.sendPairingInvitation({
                      partnerName: this.pendingPairing.partnerName,
                      chatId: this.pendingPairing.telegramChatId,
                    });
                  }
                }
                continue;
              }

              const pwdCheck = client.extractPasswordFromUpdate(
                update,
                this.pendingPairing.telegramChatId
              );
              if (pwdCheck.isPasswordCommand || (pwdCheck.valid && pwdCheck.password)) {
                // Tenta remover a mensagem com a senha para higienização
                if (pwdCheck.messageId) {
                  try {
                    await client.deleteMessage(this.pendingPairing.telegramChatId, pwdCheck.messageId);
                  } catch {
                    // Silencioso em caso de falha de remoção no Telegram
                  }
                }

                const rawPassword = pwdCheck.rawPassword ?? pwdCheck.password ?? '';
                const validation = validateMasterPassword(rawPassword, {
                  partnerName: this.pendingPairing.partnerName,
                });

                if (!validation.valid) {
                  const feedbackText = formatPasswordChecklistMessage(validation);
                  await client.sendMessage(feedbackText, {
                    chatId: this.pendingPairing.telegramChatId,
                    parseMode: 'HTML',
                  });
                  continue;
                }

                const hmacSecret = crypto.randomBytes(32).toString('hex');
                const passwordHash = hashPartnerPassword(rawPassword);
                const salt = passwordHash.split('$')[1] ?? '';
                const kit = generateRecoveryKit();

                // Relê: comandos do Ajudante atual tratados acima já gravaram (sem isso um /bloquear se perderia).
                const { state: latest } = this.loadState();
                const nextState: MonBlockPersistentState = {
                  ...latest,
                  version: latest.version + 1,
                  paired: true,
                  cooldown: { startedAtMs: null, purpose: null },
                  partnerCredentials: {
                    passwordHash,
                    salt,
                    hmacSecret,
                    recoveryCodeHashes: kit.hashedCodes,
                    usedTokens: latest.partnerCredentials?.usedTokens ?? [],
                    telegramChatId: this.pendingPairing.telegramChatId,
                  },
                  updatedAtMs: now,
                };

                this.save(nextState);
                this.store.writeTombstone({
                  pairedAtMs: trustedNow,
                  telegramChatId: this.pendingPairing.telegramChatId,
                });
                await this.notifyFormerPartner(
                  latest.partnerCredentials?.telegramChatId,
                  this.pendingPairing.telegramChatId,
                  latest.telegramBot?.token
                );
                await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

                // Envia os 5 códigos de emergência exclusivamente ao Telegram do Ajudante
                await client.sendEmergencyKit({
                  codes: kit.plainCodes,
                  partnerName: this.pendingPairing.partnerName,
                  chatId: this.pendingPairing.telegramChatId,
                });

                const finalizedPartnerName = this.pendingPairing.partnerName;
                this.pendingPairing = null;

                return {
                  status: 200,
                  paired: true,
                  pending: false,
                  partnerName: finalizedPartnerName,
                };
              }
            }
          }

          return {
            status: 200,
            paired: state.paired,
            pending: true,
            partnerName: this.pendingPairing.partnerName,
            telegramChatId: maskTelegramChatId(this.pendingPairing.telegramChatId),
            ...(pollRes.error ? { error: pollRes.error } : {}),
          };
        } finally {
          this.isCheckingPairing = false;
        }
      }

      case 'CANCEL_PAIRING': {
        this.pendingPairing = null;
        return {
          status: 200,
          cancelled: true,
        };
      }

      case 'PAIR_PARTNER': {
        if (state.paired && state.partnerCredentials) {
          const authorized =
            Boolean(cmd.currentPartnerPassword) &&
            verifyPartnerPassword(
              cmd.currentPartnerPassword!,
              state.partnerCredentials.passwordHash
            );
          if (!authorized) {
            return buildProblem(
              403,
              'Pareamento Já Ativo (INV-RATCHET-01)',
              'O sistema já possui um Ajudante vinculado. Substituir o pareamento exige a senha atual do Ajudante.',
              '/ipc/monblockd/pair-partner'
            );
          }
        }

        // PAIR_PARTNER não passa pelo Telegram: o chatId informado não prova nada, só o cooldown libera.
        const pairGate = this.repairingGate(state, trustedNow, undefined, '/ipc/monblockd/pair-partner');
        if (pairGate) return pairGate;

        const passwordValidation = validateMasterPassword(cmd.password ?? '', {
          partnerName: cmd.partnerName,
        });
        if (!passwordValidation.valid) {
          return buildProblem(
            400,
            'Senha Fraca (Critérios de Segurança Não Atendidos)',
            passwordValidation.errors.join(' '),
            '/ipc/monblockd/pair-partner'
          );
        }

        const hmacSecret =
          cmd.hmacSecret && cmd.hmacSecret.trim().length > 0
            ? cmd.hmacSecret.trim()
            : crypto.randomBytes(32).toString('hex');
        const passwordHash = hashPartnerPassword(cmd.password);
        const salt = passwordHash.split('$')[1] ?? '';
        const kit = generateRecoveryKit();

        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          paired: true,
          cooldown: { startedAtMs: null, purpose: null },
          partnerCredentials: {
            passwordHash,
            salt,
            hmacSecret,
            recoveryCodeHashes: kit.hashedCodes,
            usedTokens: state.partnerCredentials?.usedTokens ?? [],
            telegramChatId: cmd.telegramChatId,
          },
          updatedAtMs: now,
        };

        this.save(nextState);
        this.store.writeTombstone({ pairedAtMs: trustedNow, telegramChatId: cmd.telegramChatId });
        await this.notifyFormerPartner(state.partnerCredentials?.telegramChatId, cmd.telegramChatId, state.telegramBot?.token);
        await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

        return {
          status: 200,
          paired: true,
          recoveryCodes: kit.plainCodes,
        };
      }

      case 'MUTATE_RULES': {
        const input = normalizeMutateRules((cmd as { rules?: unknown }).rules, state.rules);
        if (!input.ok) {
          return buildProblem(400, 'Regras Inválidas', input.detail, '/ipc/monblockd/mutate-rules');
        }
        const incoming = input.rules;
        const existingBlockedSet = new Set(
          state.rules.blockedDomains.map(
            (d) => sanitizeAndNormalizeUrl(d)?.domain ?? d.trim().toLowerCase()
          )
        );
        const newBlockedCandidates = incoming.blockedDomains.filter((raw) => {
          const norm = sanitizeAndNormalizeUrl(raw)?.domain;
          return !norm || !existingBlockedSet.has(norm);
        });
        const deltaValidation = validateBatchDomains(newBlockedCandidates);
        if (!deltaValidation.valid) {
          return buildProblem(
            400,
            'Limite de Lote de Domínios Excedido (RN-WEB-04)',
            deltaValidation.error ?? 'Lote de domínios inválido.',
            '/ipc/monblockd/mutate-rules'
          );
        }

        // Domínio já gravado que não sanitiza (regra antiga) é mantido como está: sem isso ele sumia do
        // `next`, a catraca via remoção e toda mutação seguinte dava 403 para sempre.
        const storedBlocked = new Set(state.rules.blockedDomains);
        const normalizedBlockedDomains = Array.from(
          new Set(
            incoming.blockedDomains
              .map((raw) => sanitizeAndNormalizeUrl(raw)?.domain ?? (storedBlocked.has(raw) ? raw : undefined))
              .filter((d): d is string => Boolean(d))
          )
        );

        const normalizedAllowlist: string[] = [];
        for (const rawAllow of incoming.allowlistDomains) {
          const parsed = sanitizeAndNormalizeUrl(rawAllow);
          if (!parsed) {
            return buildProblem(
              400,
              'Domínio de Allowlist Inválido',
              `Domínio inválido na allowlist: "${rawAllow}".`,
              '/ipc/monblockd/mutate-rules'
            );
          }
          normalizedAllowlist.push(parsed.domain);
        }

        const partnerAuthorized = this.checkPartnerAuth(state, {
          password: cmd.partnerPassword,
          challengeCode: cmd.challengeCode,
          token: cmd.token,
          requirePermanentToken: true,
        });

        const normalizedNextRules: ProtectionRuleset = {
          enabledCategories: incoming.enabledCategories,
          blockedDomains: normalizedBlockedDomains,
          allowlistDomains: Array.from(new Set(normalizedAllowlist)),
          keywords: incoming.keywords,
          lockIncognito: incoming.lockIncognito,
        };

        const ratchetDecision = canMutateProtectionRule({
          current: state.rules,
          next: normalizedNextRules,
          partnerAuthorized,
        });

        if (!ratchetDecision.allowed) {
          return buildProblem(
            403,
            'Mutação Rejeitada pela Catraca Unidirecional (INV-RATCHET-01)',
            ratchetDecision.reason ?? 'A remoção de proteção exige autorização do Ajudante.',
            '/ipc/monblockd/mutate-rules'
          );
        }

        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          rules: normalizedNextRules,
          updatedAtMs: now,
        };

        this.save(nextState);
        await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

        return {
          status: 200,
          rules: structuredClone(nextState.rules),
        };
      }

      case 'VERIFY_OFFLINE_TOKEN': {
        if (!state.paired || !state.partnerCredentials) {
          return buildProblem(
            400,
            'Ajudante Não Pareado',
            'Não é possível validar token offline antes do pareamento do Ajudante.',
            '/ipc/monblockd/verify-offline-token'
          );
        }

        // Fase 4.1: o alvo vem do pedido salvo com esse código; sem pedido, só um domínio específico.
        const savedRequest = (state.unblockRequests ?? []).find((r) => r.challengeCode === cmd.challengeCode?.trim().toUpperCase());
        const offlineTarget = resolveGrantTarget(savedRequest?.domain ?? cmd.target);
        if (!offlineTarget) {
          return buildProblem(
            400,
            'Alvo da Liberação Inválido',
            'Informe um domínio específico: a liberação de tudo (*) não é aceita por esta via.',
            '/ipc/monblockd/verify-offline-token'
          );
        }

        const usedSet = new Set(state.partnerCredentials.usedTokens);
        const verification = verifyChallengeToken({
          secret: state.partnerCredentials.hmacSecret,
          challengeCode: cmd.challengeCode,
          token: cmd.token,
          usedTokens: usedSet,
        });

        if (!verification.valid || !verification.duration) {
          return buildProblem(
            403,
            'Token Offline Inválido ou Já Utilizado (RN-LIM-02)',
            'A assinatura HMAC não confere ou este token já foi consumido anteriormente.',
            '/ipc/monblockd/verify-offline-token'
          );
        }

        const durationMs =
          verification.duration === '15m'
            ? 15 * 60_000
            : verification.duration === '60m'
              ? 60 * 60_000
              : 365 * 24 * 3600 * 1000;

        const grant: TemporaryGrant = {
          target: offlineTarget,
          expiresAtMs: now + durationMs,
        };

        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          partnerCredentials: {
            ...state.partnerCredentials,
            usedTokens: Array.from(usedSet),
          },
          temporaryGrants: [...state.temporaryGrants, grant],
          updatedAtMs: now,
        };

        this.save(nextState);
        await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

        return {
          status: 200,
          valid: true,
          duration: verification.duration,
          grant,
        };
      }

      case 'VERIFY_RECOVERY_CODE': {
        if (!state.paired || !state.partnerCredentials) {
          return buildProblem(
            400,
            'Ajudante Não Pareado',
            'Nenhum kit de recuperação está registrado.',
            '/ipc/monblockd/verify-recovery-code'
          );
        }

        // Fase 4.1: o código de emergência libera um domínio por 1 h, nunca tudo (*).
        const recoveryTarget = resolveGrantTarget(cmd.target);
        if (!recoveryTarget) {
          return buildProblem(
            400,
            'Alvo da Liberação Inválido',
            'Informe um domínio específico: a liberação de tudo (*) não é aceita por esta via.',
            '/ipc/monblockd/verify-recovery-code'
          );
        }

        const candidate = cmd.code.trim().toUpperCase();
        const hashes = state.partnerCredentials.recoveryCodeHashes;
        let matchIndex = -1;
        for (let i = 0; i < hashes.length; i++) {
          const matched = verifyPartnerPassword(candidate, hashes[i]!);
          if (matched && matchIndex === -1) {
            matchIndex = i;
          }
        }

        if (matchIndex === -1) {
          return buildProblem(
            403,
            'Código de Emergência Inválido ou Já Consumido',
            'O código informado não corresponde a nenhum código de emergência disponível.',
            '/ipc/monblockd/verify-recovery-code'
          );
        }

        const remainingHashes = hashes.filter((_, idx) => idx !== matchIndex);
        const grant: TemporaryGrant = {
          target: recoveryTarget,
          expiresAtMs: now + 60 * 60_000,
        };

        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          partnerCredentials: {
            ...state.partnerCredentials,
            recoveryCodeHashes: remainingHashes,
          },
          temporaryGrants: [...state.temporaryGrants, grant],
          updatedAtMs: now,
        };

        this.save(nextState);
        await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

        return {
          status: 200,
          valid: true,
          remainingCodes: remainingHashes.length,
          grant,
        };
      }

      case 'TRIGGER_EMERGENCY_COOLDOWN': {
        const instance = '/ipc/monblockd/trigger-emergency-cooldown';
        // A fronteira IPC não confia no tipo: motivo fora da lista é recusado (sem padrão silencioso).
        if (cmd.purpose !== undefined && cmd.purpose !== 'uninstall' && cmd.purpose !== 'swap') {
          return buildProblem(400, 'Motivo de espera inválido', 'Use "uninstall" ou "swap".', instance);
        }
        const purpose: CooldownPurpose = cmd.purpose ?? 'uninstall';
        const active = effectiveCooldownPurpose(state.cooldown);
        if (active !== null && active !== purpose) {
          return buildProblem(409, 'Já existe uma espera em andamento', 'Cancele a espera atual antes de iniciar outra.', instance);
        }
        if (purpose === 'swap' && !state.partnerCredentials) {
          return buildProblem(400, 'Não há Ajudante para trocar', 'Pareie um Ajudante; a troca só existe com um Ajudante vinculado.', instance);
        }
        const startedAtMs = state.cooldown.startedAtMs ?? trustedNow;
        const cooldownEval = evaluateEmergencyCooldown(
          new Date(startedAtMs).toISOString(),
          trustedNow
        );

        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          cooldown: { startedAtMs, purpose },
          updatedAtMs: now,
        };

        this.save(nextState);

        return {
          status: 200,
          unlocked: cooldownEval.unlocked,
          remainingHours: cooldownEval.remainingHours,
          startedAtMs,
          purpose,
        };
      }

      case 'CANCEL_EMERGENCY_COOLDOWN': {
        // Cancelar só endurece: não exige credencial. O Ajudante não tem comando equivalente (sem veto).
        if (state.cooldown.startedAtMs === null) return { status: 200, cancelled: false };
        const cancelledPurpose = effectiveCooldownPurpose(state.cooldown);
        this.save({
          ...state,
          version: state.version + 1,
          cooldown: { startedAtMs: null, purpose: null },
          lastCooldownAlert: undefined,
          updatedAtMs: now,
        });
        const partnerChatId = state.partnerCredentials?.telegramChatId;
        if (state.paired && partnerChatId) {
          const what = cancelledPurpose === 'swap' ? 'trocar de Ajudante' : 'desinstalar o monBlock';
          try {
            await this.telegramFor(partnerChatId, state.telegramBot?.token).sendAlert(
              `✅ A espera de 72 h para ${what} foi cancelada.`,
              partnerChatId
            );
          } catch (err) {
            console.warn(JSON.stringify({ level: 'warn', event: 'cooldown.cancel_notice_failed', err: (err as Error)?.message ?? String(err) }));
          }
        }
        return { status: 200, cancelled: true };
      }

      case 'REVOKE_GRANTS_ON_SLEEP': {
        const revokedCount = state.temporaryGrants.length;
        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          temporaryGrants: [],
          updatedAtMs: now,
        };

        this.save(nextState);
        await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

        return {
          status: 200,
          revokedCount,
          temporaryGrants: [],
        };
      }

      case 'MIGRATE_LEGACY_STATE': {
        const instance = '/ipc/monblockd/migrate-legacy-state';
        if (state.migration && state.migration.id === cmd.migrationId) {
          return { status: 200, migrated: true, format: state.migration.format, paired: state.migration.paired };
        }
        if (
          typeof cmd.migrationId !== 'string' ||
          cmd.migrationId.length === 0 ||
          cmd.migrationId.length > 128 ||
          (cmd.format !== 'MBV1' && cmd.format !== 'LEGACY_JSON')
        ) {
          return buildProblem(400, 'Migração Inválida', 'Informe `format` e `migrationId` válidos.', instance);
        }
        if (state.migration || state.partnerCredentials || this.store.readTombstone()) {
          return buildProblem(
            409,
            'Migração Recusada (RN-DAEMON-10)',
            'O serviço protegido já tem um Ajudante ou já recebeu uma migração.',
            instance
          );
        }
        // JSON legado: chave de integridade pública, então as credenciais não provam nada.
        const legacy = parseLegacyState(cmd.state, cmd.format === 'MBV1');
        if (!legacy) {
          return buildProblem(400, 'Estado Legado Malformado', 'Os cofres antigos não têm o formato esperado.', instance);
        }

        const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]));
        const credentials = legacy.credentials;
        const paired = Boolean(credentials);
        const nextState: MonBlockPersistentState = {
          ...state,
          version: state.version + 1,
          paired: paired || state.paired,
          rules: {
            enabledCategories: union(state.rules.enabledCategories, legacy.categories),
            blockedDomains: union(state.rules.blockedDomains, legacy.domains),
            allowlistDomains: state.rules.allowlistDomains,
            keywords: union(state.rules.keywords, legacy.keywords),
            lockIncognito: true,
          },
          ...(credentials ? { partnerCredentials: credentials } : {}),
          migration: { id: cmd.migrationId, format: cmd.format, paired },
          updatedAtMs: now,
        };

        this.save(nextState);
        if (credentials) {
          this.store.writeTombstone({ pairedAtMs: trustedNow, telegramChatId: credentials.telegramChatId });
        }
        await this.enforcer.applyWebRules(nextState.rules, nextState.temporaryGrants);

        // ponytail: aviso só informativo. Ele vai ao chatId do próprio payload migrado, então um
        // "não reconheço" não protegeria contra um payload forjado (risco aceito na ADR-0007).
        if (credentials?.telegramChatId) {
          await this.telegramFor(credentials.telegramChatId, state.telegramBot?.token).sendAlert(
            '🛡️ O monBlock passou para o modo protegido (serviço do sistema) e o seu vínculo como Ajudante foi mantido.',
            credentials.telegramChatId
          );
        }
        return { status: 200, migrated: true, format: cmd.format, paired };
      }

      case 'UNINSTALL_AUTHORIZED': {
        const authorizedByPartner = this.checkPartnerAuth(state, {
          password: cmd.password,
          challengeCode: cmd.challengeCode,
          token: cmd.token,
          requirePermanentToken: true,
        });

        const authorizedByCooldown = this.cooldownUnlockedFor(state, trustedNow, 'uninstall');

        if (!authorizedByPartner && !authorizedByCooldown) {
          return buildProblem(
            403,
            'Desinstalação Não Autorizada (RN-DAEMON-06)',
            'A desinstalação exige senha mestra do Ajudante, token UNLOCK-PERMANENT válido ou conclusão do Cooldown de 72 horas.',
            '/ipc/monblockd/uninstall-authorized'
          );
        }

        // Fase 5.4: o watchdog não reaplica as regras por cima da limpeza enquanto a desinstalação corre.
        this.uninstallPending = true;
        try {
          await this.enforcer.restoreSystemCleanState();
        } catch (err) {
          // Limpeza incompleta: volta a proteger (fail-closed) e conta a falha para o app.
          this.uninstallPending = false;
          console.error(JSON.stringify({ level: 'error', event: 'uninstall.cleanup_failed', err: (err as Error)?.message ?? String(err) }));
          await this.applyForTick(state.rules, state.temporaryGrants);
          return buildProblem(500, 'Desinstalação incompleta', 'A limpeza do sistema falhou; a proteção foi reaplicada. Tente de novo.', '/ipc/monblockd/uninstall-authorized');
        }
        this.store.clearTombstone();
        this.save({
          ...state,
          version: state.version + 1,
          temporaryGrants: [],
          updatedAtMs: now,
        });
        const uninstallChatId = state.partnerCredentials?.telegramChatId;
        if (uninstallChatId) {
          await this.telegramFor(uninstallChatId, state.telegramBot?.token).sendAlert(
            'ℹ️ O monBlock foi desinstalado com autorização (credencial do Ajudante ou cooldown de 72h concluído).',
            uninstallChatId
          );
        }
        try {
          this.onUninstalled?.();
        } catch (err) {
          // Desinstalador não agendado: o serviço continuaria rodando sem regras. Volta a proteger e
          // responde 500; uma nova tentativa (já autorizada pelo cooldown ou nova credencial) refaz tudo.
          this.uninstallPending = false;
          console.error(JSON.stringify({ level: 'error', event: 'uninstall.schedule_failed', err: (err as Error)?.message ?? String(err) }));
          await this.applyForTick(state.rules, []);
          return buildProblem(500, 'Desinstalação não agendada', 'O desinstalador não iniciou; a proteção foi reaplicada. Tente de novo.', '/ipc/monblockd/uninstall-authorized');
        }

        return {
          status: 200,
          uninstalled: true,
        };
      }
    }
  }
}
