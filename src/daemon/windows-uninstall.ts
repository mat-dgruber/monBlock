/**
 * @file windows-uninstall.ts
 * @description W12 (ADR-0016 D4): depois do `UNINSTALL_AUTHORIZED`, o daemon agenda uma tarefa SYSTEM que
 * roda o `uninstall.ps1`. Uma tarefa sobrevive à parada do serviço; um spawn `detached` é morto pelo WinSW
 * junto com a árvore (S0, P6). A mesma tarefa é `onstart`: se a desinstalação cair no meio (queda de
 * energia), roda de novo no próximo boot; o script apaga a tarefa só quando termina.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const UNINSTALL_TASK_NAME = 'monBlock\\Uninstall';

type ExecFn = (file: string, args: string[], options: { encoding: 'utf8'; timeout: number; windowsHide: boolean }) => string;
type ExecOpts = Parameters<ExecFn>[2];

/** Copia o script para `dir` trancado em SY/BA; recebe o `icacls` absoluto. */
export type StageFn = (src: string, dir: string, icacls: string, execFn: ExecFn, opts: ExecOpts) => void;

/**
 * Fase 5.4: `%ProgramData%` deixa Usuários criarem arquivos nas subpastas, então a pasta é recriada,
 * trancada, tudo dentro passa a ter dono BA e a ACL herdada, e só então o script é copiado (com o destino
 * apagado antes, para não escrever através de um hardlink plantado).
 */
export const defaultStage: StageFn = (src, dir, icacls, execFn, opts) => {
  fs.rmSync(dir, { recursive: true, force: true }); // não segue junctions: remove o link
  fs.mkdirSync(dir, { recursive: true });
  execFn(icacls, [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)(F)', '*S-1-5-32-544:(OI)(CI)(F)'], opts);
  execFn(icacls, [dir, '/setowner', '*S-1-5-32-544', '/T', '/C', '/Q'], opts);
  if (fs.readdirSync(dir).length > 0) execFn(icacls, [path.join(dir, '*'), '/reset', '/T', '/C', '/Q'], opts);
  const dest = path.join(dir, 'uninstall.ps1');
  fs.rmSync(dest, { force: true });
  fs.copyFileSync(src, dest);
};

export function scheduleWindowsUninstall(
  installDir: string,
  execFn: ExecFn = execFileSync as unknown as ExecFn,
  env: NodeJS.ProcessEnv = process.env,
  log: (msg: string) => void = (m) => console.error(m),
  stage: StageFn = defaultStage
): boolean {
  const systemRoot = env.SystemRoot ?? 'C:\\Windows';
  const programData = env.ProgramData ?? 'C:\\ProgramData';
  const schtasks = path.win32.join(systemRoot, 'System32', 'schtasks.exe');
  const icacls = path.win32.join(systemRoot, 'System32', 'icacls.exe');
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const stageDir = path.win32.join(programData, 'monBlock-uninstall');
  const script = path.win32.join(stageDir, 'uninstall.ps1');
  const tr = `"${powershell}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}"`;
  const opts = { encoding: 'utf8' as const, timeout: 15_000, windowsHide: true };
  try {
    stage(path.win32.join(installDir, 'uninstall.ps1'), stageDir, icacls, execFn, opts);
    execFn(schtasks, ['/create', '/tn', UNINSTALL_TASK_NAME, '/tr', tr, '/ru', 'SYSTEM', '/sc', 'onstart', '/rl', 'HIGHEST', '/f'], opts);
    execFn(schtasks, ['/run', '/tn', UNINSTALL_TASK_NAME], opts);
    return true;
  } catch (err) {
    log(`[monblockd] falha ao agendar a desinstalação: ${(err as Error).message}`);
    return false;
  }
}
