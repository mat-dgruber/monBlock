import crypto from 'node:crypto';
import fs from 'node:fs';
import { domainToASCII } from 'node:url';

// MARK: - Constantes e Allowlist de Infraestrutura Crítica

/**
 * Domínios críticos de infraestrutura e autenticação que jamais podem ser
 * bloqueados no `/etc/hosts` para evitar perda de comunicação com o Ajudante
 * (Telegram) ou travamento de login OAuth/loopback local.
 */
export const CRITICAL_INFRA_ALLOWLIST: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  'api.telegram.org',
  'accounts.google.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
]);

const START_MARKER = '# >>> MONBLOCK START >>>';
const END_MARKER = '# <<< MONBLOCK END <<<';
const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

// MARK: - Escrita Atômica e Rollback do /etc/hosts

/**
 * Aplica de forma atômica o bloqueio de domínios no arquivo `/etc/hosts` (ou caminho equivalente).
 *
 * Preserva integralmente o conteúdo original fora dos delimitadores do monBlock,
 * cria um backup `.monblock.bak` na primeira execução (se o arquivo existir), filtra domínios
 * da allowlist crítica e rejeita entradas com quebras de linha ou sintaxe inválida,
 * grava em arquivo temporário único e executa `fs.renameSync` atômico.
 *
 * @param hostsFilePath Caminho absoluto do arquivo hosts alvo.
 * @param blockedDomains Lista de domínios a serem redirecionados para `0.0.0.0`.
 * @returns Objeto contendo o caminho do backup gerado e a quantidade de domínios aplicados.
 */
/**
 * O `/etc/hosts` precisa ser legível por todos: o mDNSResponder roda sem root e, com 0600, ignora o
 * arquivo inteiro (os sites continuam abrindo). O daemon usa umask 077, então o modo é explícito.
 */
export const HOSTS_FILE_MODE = 0o644;

const WINDOWS_REPLACE_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Troca `target` pelo conteúdo de `tmp`. Primeiro por `rename` (atômico). No Windows o `rename` por cima
 * de um arquivo aberto por outro processo sem `FILE_SHARE_DELETE` dá EPERM — é o que acontece com o hosts
 * (cliente DNS, antivírus), visto no teste real como SYSTEM. Aí o conteúdo é copiado por cima (`CopyFile`
 * só precisa de escrita compartilhada). Não é atômico; o `.monblock.bak` e o drift do watchdog cobrem.
 */
export function replaceFileFromTemp(
  tmp: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
  rename: (from: string, to: string) => void = fs.renameSync,
  copy: (from: string, to: string) => void = fs.copyFileSync,
  sleep: (ms: number) => void = sleepSync
): void {
  try {
    rename(tmp, target);
    return;
  } catch (err) {
    if (platform !== 'win32' || !WINDOWS_REPLACE_LOCK_CODES.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
  }
  // A trava é intermitente (o antivírus inspeciona o hosts logo após cada escrita): até ~3 s de novas tentativas.
  const delays = [0, 100, 200, 400, 800, 1500];
  for (let i = 0; ; i++) {
    sleep(delays[i]);
    try {
      copy(tmp, target);
      fs.unlinkSync(tmp);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!WINDOWS_REPLACE_LOCK_CODES.has(code) || i === delays.length - 1) throw err;
    }
  }
}

function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function applyAtomicHostsBlock(
  hostsFilePath: string,
  blockedDomains: string[]
): { backupPath: string; writtenCount: number; changed: boolean } {
  const backupPath = `${hostsFilePath}.monblock.bak`;
  const hostsExists = fs.existsSync(hostsFilePath);
  const current = hostsExists ? fs.readFileSync(hostsFilePath, 'utf8') : '';
  const { content: nextContent, writtenCount } = buildManagedHostsContent(current, blockedDomains);

  // Sem mudança, não reescreve: o watchdog reaplica a cada 60 s (ADR-0007).
  if (hostsExists && nextContent === current) {
    return { backupPath, writtenCount, changed: false };
  }

  if (hostsExists && !fs.existsSync(backupPath)) {
    // Fase 5.5: o backup nunca guarda o bloco do monBlock (backup apagado com o bloco já no hosts).
    fs.writeFileSync(backupPath, current.includes(START_MARKER) ? stripManagedBlock(current) : current, 'utf8');
  }

  const tmpPath = `${hostsFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, nextContent, { encoding: 'utf8', mode: HOSTS_FILE_MODE });
    fs.chmodSync(tmpPath, HOSTS_FILE_MODE); // o umask 077 do daemon ignora o `mode` acima
    replaceFileFromTemp(tmpPath, hostsFilePath);
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignora erro residual de limpeza
    }
  }

  return { backupPath, writtenCount, changed: true };
}

/**
 * Monta o conteúdo do hosts: linhas do usuário intactas + bloco gerenciado do monBlock.
 * Pura, para que `verifyApplied` compare o disco com o esperado.
 */
export function buildManagedHostsContent(
  current: string,
  blockedDomains: string[]
): { content: string; writtenCount: number } {
  const baseContent = current
    .replace(new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}\\n?`, 'g'), '')
    .trimEnd();

  const safeDomains = Array.from(
    new Set(
      blockedDomains
        .filter((raw) => typeof raw === 'string' && !/[\r\n]/.test(raw))
        .map((d) => domainToASCII(d.trim().toLowerCase().replace(/^www\./, '')))
        .filter((d) => d.length > 0 && HOSTNAME_RE.test(d) && !CRITICAL_INFRA_ALLOWLIST.has(d))
    )
  );

  const lines: string[] = [START_MARKER];
  for (const domain of safeDomains) {
    lines.push(`0.0.0.0 ${domain}`);
    lines.push(`0.0.0.0 www.${domain}`);
  }
  lines.push(END_MARKER);

  return { content: `${baseContent}\n\n${lines.join('\n')}\n`, writtenCount: safeDomains.length };
}

/**
 * Restaura atomicamente o arquivo `/etc/hosts` a partir do backup `.monblock.bak`.
 *
 * @param hostsFilePath Caminho absoluto do arquivo hosts alvo.
 * @returns `true` se o backup existia e foi restaurado com sucesso; `false` caso contrário.
 */
export function rollbackHostsFromBackup(hostsFilePath: string): boolean {
  const backupPath = `${hostsFilePath}.monblock.bak`;
  if (!fs.existsSync(backupPath)) return false;
  const tmpPath = `${hostsFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.copyFileSync(backupPath, tmpPath);
    fs.chmodSync(tmpPath, HOSTS_FILE_MODE); // o backup nasce 0600 (umask 077); o hosts restaurado precisa ser legível
    replaceFileFromTemp(tmpPath, hostsFilePath); // fase 5.4: o hosts aberto pelo DNS dá EPERM no rename
    return true;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignora erro residual de limpeza
    }
  }
}

const MANAGED_BLOCK_RE = new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}\\r?\\n?`, 'g');

/** Conteúdo sem o(s) bloco(s) do monBlock, terminando em uma quebra de linha (ou vazio). */
export function stripManagedBlock(content: string): string {
  const cleaned = content.replace(MANAGED_BLOCK_RE, '').trimEnd();
  return cleaned ? `${cleaned}\n` : '';
}

/**
 * Fase 5.5: desinstalação. Tira só o bloco entre os marcadores do hosts atual (preserva o que a pessoa
 * ou outro programa acrescentou depois da instalação). O `.monblock.bak` é o último recurso, quando o
 * hosts sumiu ou não dá para ler, e só se ele próprio não tiver o bloco.
 */
export function removeManagedHostsBlock(hostsFilePath: string): 'stripped' | 'backup' | 'none' {
  const read = (p: string): string | null => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  };
  const backupPath = `${hostsFilePath}.monblock.bak`;
  const backup = read(backupPath);
  const usableBackup = backup !== null && !backup.includes(START_MARKER) ? backup : null;
  const current = read(hostsFilePath);
  if (current !== null) {
    const cleaned = stripManagedBlock(current);
    // Mesmo conteúdo do backup (fora espaços no fim e CRLF): volta os bytes originais exatos.
    const norm = (s: string) => s.replace(/\r\n/g, '\n').trimEnd();
    if (usableBackup !== null && norm(usableBackup) === norm(cleaned)) {
      return rollbackHostsFromBackup(hostsFilePath) ? 'backup' : 'none';
    }
    if (cleaned === current) return 'stripped';
    const tmpPath = `${hostsFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, cleaned, { encoding: 'utf8', mode: HOSTS_FILE_MODE });
      fs.chmodSync(tmpPath, HOSTS_FILE_MODE);
      replaceFileFromTemp(tmpPath, hostsFilePath);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignora erro residual de limpeza
      }
    }
    return 'stripped';
  }
  if (usableBackup !== null) return rollbackHostsFromBackup(hostsFilePath) ? 'backup' : 'none';
  return 'none';
}

/**
 * Fase 5.4: roda todos os passos da limpeza mesmo que um falhe (um registro travado não deixa o hosts
 * bloqueado) e, no fim, lança um erro com os nomes dos que falharam.
 */
export async function runIsolatedSteps(steps: Array<[name: string, run: () => unknown]>): Promise<void> {
  const failed: string[] = [];
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (err) {
      failed.push(name);
      console.error(JSON.stringify({ level: 'error', event: 'uninstall.step_failed', step: name, err: (err as Error)?.message ?? String(err) }));
    }
  }
  if (failed.length > 0) throw new Error(`Limpeza incompleta: ${failed.join(', ')}`);
}
