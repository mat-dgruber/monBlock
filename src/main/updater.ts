/**
 * Atualização in-app do monBlock (`src/main/updater.ts`, ADR-0020).
 *
 * - Consulta `/releases/latest` do GitHub (só releases estáveis).
 * - Só confia no SHA-256 de um manifesto `monBlock-<versão>.manifest.json` assinado em Ed25519 pela chave
 *   de releases do autor (`release-key.ts`), que não fica no GitHub. `.sha256` e notas da release são ignorados.
 * - Baixa o instalador para a pasta temporária e confere o hash antes de devolver o caminho.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { RELEASE_PUBLIC_KEY_PEM } from './release-key.js';

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion?: string;
  releaseNotes?: string;
  installerUrl?: string;
  sha256?: string;
  error?: string;
}

export interface CheckForUpdatesOptions {
  currentVersion: string;
  repo?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Escolhe o instalador da release: `.pkg` no macOS, `monBlock-Setup-*.exe` no Windows (W16). */
  platform?: NodeJS.Platform;
  /** Chave pública Ed25519 (PEM) das releases; testes injetam a sua. */
  publicKey?: string;
}

/** Asset do instalador de cada plataforma; outras plataformas não recebem arquivo. */
export function isInstallerAssetFor(name: string, platform: NodeJS.Platform): boolean {
  if (platform === 'darwin') return name.endsWith('.pkg');
  if (platform === 'win32') return /^monBlock-Setup-[\w.-]+\.exe$/i.test(name);
  return false;
}

export interface DownloadUpdateOptions {
  installerUrl: string;
  expectedSha256?: string;
  targetDir?: string;
  fetchFn?: typeof fetch;
  onProgress?: (percent: number) => void;
}

export interface DownloadUpdateResult {
  success: boolean;
  installerPath?: string;
  error?: string;
}

const MAX_MANIFEST_BYTES = 64 * 1024;

export interface ReleaseManifest {
  schema: 1;
  version: string;
  files: Array<{ name: string; sha256: string }>;
}

/**
 * Verifica a assinatura Ed25519 sobre os bytes exatos do manifesto e só então faz o parse.
 * Lança erro legível em qualquer falha (fail-closed).
 */
export function verifyReleaseManifest(manifest: Buffer, signatureB64: string, publicKeyPem: string, expectedVersion: string): ReleaseManifest {
  if (manifest.length > MAX_MANIFEST_BYTES) throw new Error('atualização sem assinatura válida (manifesto grande demais)');
  let ok = false;
  try {
    ok = crypto.verify(null, manifest, crypto.createPublicKey(publicKeyPem), Buffer.from(signatureB64.trim(), 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error('atualização sem assinatura válida');
  const parsed = JSON.parse(manifest.toString('utf8')) as ReleaseManifest;
  if (parsed.schema !== 1 || !Array.isArray(parsed.files)) throw new Error('atualização sem assinatura válida (manifesto inválido)');
  if (parsed.version !== expectedVersion) {
    throw new Error(`versão do manifesto (${parsed.version}) difere da release (${expectedVersion})`);
  }
  return parsed;
}

/**
 * Compara duas versões SemVer simples (com suporte a sufixo pré-release e prefixo 'v').
 * Retorna:
 * > 0 se v1 > v2
 * < 0 se v1 < v2
 * 0 se v1 == v2
 */
export function compareSemver(v1: string, v2: string): number {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, '');
    const [main, pre] = clean.split('-');
    const parts = (main || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
    while (parts.length < 3) parts.push(0);
    return { parts, isPre: Boolean(pre) };
  };

  const p1 = parse(v1);
  const p2 = parse(v2);

  for (let i = 0; i < 3; i++) {
    const diff = (p1.parts[i] || 0) - (p2.parts[i] || 0);
    if (diff !== 0) return diff;
  }

  if (p1.isPre && !p2.isPre) return -1;
  if (!p1.isPre && p2.isPre) return 1;

  return 0;
}

/**
 * Consulta o endpoint público de releases do GitHub com timeout e proteção contra rate-limit.
 */
export async function checkForAppUpdates(options: CheckForUpdatesOptions): Promise<UpdateCheckResult> {
  const { currentVersion, repo = 'mat-dgruber/monBlock', fetchFn = fetch, timeoutMs = 10_000 } = options;

  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': `monBlock/${currentVersion}`,
      },
    });

    if (!response.ok) {
      return {
        hasUpdate: false,
        currentVersion,
        error: `HTTP ${response.status} ao consultar releases (${response.statusText})`,
      };
    }

    const data = (await response.json()) as {
      tag_name?: string;
      body?: string;
      assets?: Array<{ name: string; browser_download_url: string }>;
    };

    const latestTag = data.tag_name || '';
    const latestClean = latestTag.replace(/^v/i, '');
    const currentClean = currentVersion.replace(/^v/i, '');

    const hasUpdate = Boolean(latestClean) && compareSemver(latestClean, currentClean) > 0;

    let installerUrl: string | undefined;
    let sha256: string | undefined;

    const assets = Array.isArray(data.assets) ? data.assets : [];
    const installerAsset = hasUpdate ? assets.find((a) => isInstallerAssetFor(a.name, options.platform ?? process.platform)) : undefined;
    if (installerAsset) {
      try {
        const manifestName = `monBlock-${latestClean}.manifest.json`;
        const fetchAsset = async (name: string): Promise<Buffer> => {
          const asset = assets.find((a) => a.name === name);
          if (!asset) throw new Error(`atualização sem assinatura válida (falta ${name})`);
          const res = await fetchFn(asset.browser_download_url, {
            signal: controller.signal,
            headers: { 'User-Agent': `monBlock/${currentVersion}` },
          });
          if (!res.ok) throw new Error(`atualização sem assinatura válida (HTTP ${res.status} em ${name})`);
          return Buffer.from(await res.arrayBuffer());
        };
        const manifest = verifyReleaseManifest(
          await fetchAsset(manifestName),
          (await fetchAsset(`${manifestName}.sig`)).toString('utf8'),
          options.publicKey ?? RELEASE_PUBLIC_KEY_PEM,
          latestClean
        );
        const entry = manifest.files.find((f) => f.name === installerAsset.name);
        if (!entry || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
          throw new Error(`atualização sem assinatura válida (${installerAsset.name} fora do manifesto)`);
        }
        installerUrl = installerAsset.browser_download_url;
        sha256 = entry.sha256.toLowerCase();
      } catch (err: unknown) {
        return {
          hasUpdate: false,
          currentVersion,
          latestVersion: latestClean || undefined,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return {
      hasUpdate,
      currentVersion,
      latestVersion: latestClean || undefined,
      releaseNotes: data.body || undefined,
      installerUrl,
      sha256,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      hasUpdate: false,
      currentVersion,
      error: `Falha de rede ao verificar atualizações: ${msg}`,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Realiza o download assistido do arquivo `.pkg` oficial, validando o hash SHA-256.
 */
export async function downloadAppUpdate(options: DownloadUpdateOptions): Promise<DownloadUpdateResult> {
  const {
    installerUrl,
    expectedSha256,
    targetDir = os.tmpdir(),
    fetchFn = fetch,
    onProgress,
  } = options;

  // Política estrita Fail-Closed: se não há SHA-256 e unverified não foi explicitamente consentido, recusa
  if (!expectedSha256) {
    return {
      success: false,
      error: 'Atualização recusada (Fail-Closed Zero-Trust): a release não possui assinatura de integridade SHA-256 verificável.',
    };
  }

  const filename = path.basename(installerUrl.split('?')[0] || 'monblock-update.pkg');
  const tempPath = path.join(targetDir, `${filename}.${Date.now()}.download`);
  const finalPath = path.join(targetDir, filename);

  try {
    const response = await fetchFn(installerUrl, {
      headers: { 'User-Agent': 'monBlock-Updater' },
    });

    if (!response.ok) {
      return {
        success: false,
        error: `HTTP ${response.status} ao baixar pacote (${response.statusText})`,
      };
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Validação criptográfica do hash SHA-256
    const calculatedHash = crypto.createHash('sha256').update(buffer).digest('hex');

    if (expectedSha256) {
      const cleanExpected = expectedSha256.trim().toLowerCase();
      if (calculatedHash !== cleanExpected) {
        return {
          success: false,
          error: `Integridade comprometida: SHA-256 divergente (calculado: ${calculatedHash}, esperado: ${cleanExpected})`,
        };
      }
    }

    fs.writeFileSync(tempPath, buffer);
    fs.renameSync(tempPath, finalPath);

    if (typeof onProgress === 'function') {
      onProgress(100);
    }

    return {
      success: true,
      installerPath: finalPath,
    };
  } catch (err: unknown) {
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignora falha de limpeza
      }
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      error: `Erro ao transferir arquivo: ${msg}`,
    };
  }
}

