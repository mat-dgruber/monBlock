/**
 * @file windows-system-exe.ts
 * @description Fase 4.4: executáveis do sistema por caminho absoluto. O processo SYSTEM não procura
 * `reg`, `icacls`, `ipconfig` etc. no PATH nem no diretório atual (um `reg.exe` plantado não roda).
 */

import path from 'node:path';

const SYSTEM32_TOOLS: Readonly<Record<string, string>> = {
  reg: 'reg.exe',
  icacls: 'icacls.exe',
  ipconfig: 'ipconfig.exe',
  schtasks: 'schtasks.exe',
  whoami: 'whoami.exe',
  sc: 'sc.exe',
  powershell: path.win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'),
};

/**
 * Caminho absoluto em `%SystemRoot%\System32` para uma ferramenta conhecida (`reg`, `icacls`...).
 * Caminho já absoluto ou nome fora da lista volta como veio (quem chama decide).
 */
export function systemExe(name: string, env: NodeJS.ProcessEnv = process.env): string {
  if (path.win32.isAbsolute(name)) return name;
  const key = name.toLowerCase().replace(/\.exe$/, '');
  const rel = SYSTEM32_TOOLS[key];
  if (!rel) return name;
  // SystemRoot só é confiável no serviço (vem do SCM); o padrão cobre o processo sem a variável.
  const root = env.SystemRoot && path.win32.isAbsolute(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  return path.win32.join(root, 'System32', rel);
}
