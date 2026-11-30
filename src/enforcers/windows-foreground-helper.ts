/**
 * @file windows-foreground-helper.ts
 * @description Helper persistente da Camada 3 no Windows (W8, ADR-0016 D4).
 *
 * Um único `powershell.exe` compila o P/Invoke uma vez e responde `probe` com o processo e o título da
 * janela em primeiro plano (S0-E2/P8: p95 9,9 ms, ~0,4% de um núcleo). Regras:
 * - só conta como pronto depois do handshake `{"ready":true}`: em CLM/AppLocker o PowerShell sai com 0
 *   sem imprimir nada (P8), então código de saída não prova nada;
 * - probe sem resposta em 2 s mata o processo; o próximo probe recria (sem backoff);
 * - 3 falhas seguidas de subida → `unavailable` até o app reiniciar (nada de loop martelando o sistema);
 * - aceita só os comandos fixos `probe` e `navigate <hwnd> <url>`; o script vem de constante;
 * - A1 (plano 2026-11-29 v2): o `probe` também traz `hwnd` e a URL da aba lida por UI Automation (só em
 *   memória); o `navigate` põe a página de bloqueio na mesma aba (Chrome/Edge/Brave) com `SetValue` + um
 *   Enter, só se todas as travas passarem. Senão responde `ok:false` e o app abre aba nova.
 */

import { spawn } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export interface ForegroundProbe {
  proc: string;
  title: string;
  /** Janela em primeiro plano (decimal), para o `navigate` conferir que é a mesma. */
  hwnd?: string;
  /** URL da aba ativa lida por UI Automation (A1). Só em memória: nunca vai para log. */
  url?: string;
}

/** Resultado do `navigate` (página de bloqueio na mesma aba). `why` explica a recusa; o app cai na aba nova. */
export interface NavigateResult {
  ok: boolean;
  why?: string;
}

/** Única URL que o `navigate` aceita (a página de bloqueio local). A validação se repete no PowerShell. */
export const SAME_TAB_URL_PREFIX = 'http://127.0.0.1:49152/blocked?';

export function isValidNavigateRequest(hwnd: string, url: string): boolean {
  return (
    /^\d{1,20}$/.test(hwnd) &&
    url.startsWith(SAME_TAB_URL_PREFIX) &&
    url.length <= 2048 &&
    !/[\s"'`]/.test(url)
  );
}

export interface HelperChild extends EventEmitter {
  stdout: EventEmitter | null;
  stdin: { write(data: string): boolean; end(): void } | null;
  kill(): boolean;
}

export type HelperSpawnFn = () => HelperChild;
/** `degraded`: 5 ou mais pedidos seguidos sem resposta (fase 5.3); segue tentando. */
export type HelperStatus = 'idle' | 'ready' | 'degraded' | 'unavailable';

// Atenção: dentro de String.raw não pode haver crase nem "dólar + chave" (fecham/interpolam o template JS).
const LOOP_SCRIPT = String.raw`
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$src = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MonBlockForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  public static uint IdleMs() {
    var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i);
    if (!GetLastInputInfo(ref i)) return 0;
    return unchecked((uint)Environment.TickCount - i.dwTime);
  }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static bool Enter() {
    var a = new INPUT[2];
    a[0].type = 1; a[0].ki.wVk = 0x0D;
    a[1].type = 1; a[1].ki.wVk = 0x0D; a[1].ki.dwFlags = 2;
    return SendInput(2, a, Marshal.SizeOf(typeof(INPUT))) == 2;
  }
}
'@
try { Add-Type -TypeDefinition $src -ErrorAction Stop } catch { exit 3 }
# UI Automation (A1): sem ela o helper segue só com processo e título.
$uia = $false
try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes -ErrorAction Stop; $uia = $true } catch { }
$browsers = @('chrome', 'msedge', 'brave', 'dia', 'arc', 'chromium', 'vivaldi', 'opera')
$sameTab = @('chrome', 'msedge', 'brave')
$blockPrefix = 'http://127.0.0.1:49152/blocked?'
$script:lastHwnd = ''
function Get-ProcName([IntPtr]$h) {
  [uint32]$procId = 0
  [void][MonBlockForeground]::GetWindowThreadProcessId($h, [ref]$procId)
  try { return [Diagnostics.Process]::GetProcessById([int]$procId).ProcessName } catch { return '' }
}
function Get-Bar($win) {
  # Barra de endereço: o primeiro Edit com ValuePattern editável (Chrome, Edge, Brave; a do Dia não tem).
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  foreach ($e in $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
    $p = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) { return $e }
  }
  return $null
}
function Get-DocUrl($win) {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
  $d = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $vp = $null
  if ($d -and $d.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { return $vp.Current.Value }
  return ''
}
function Get-Url([IntPtr]$h) {
  # Página (Document) primeiro; a barra só sem foco (com foco ela traz o que a pessoa está digitando).
  try {
    $win = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $v = Get-DocUrl $win
    if ($v -match '^https?://') { return $v }
    $bar = Get-Bar $win
    if ($bar -and -not $bar.Current.HasKeyboardFocus) {
      $v = $bar.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
      if ($v -match '^https?://') { return $v }
      if ($v -match '^[\w.-]+\.[a-z]{2,}(?:[/:?#]\S*)?$') { return 'https://' + $v }
    }
  } catch { }
  return $null
}
function Invoke-Navigate([string]$hwndStr, [string]$url) {
  # Travas repetidas aqui (o app já valida): só a página de bloqueio, mesma janela do último probe, navegador
  # da lista, sem entrada da pessoa nos últimos 300 ms, foco na própria barra com a URL escrita.
  if (-not $uia) { return '{"ok":false,"why":"no-uia"}' }
  if ($url.Length -gt 2048 -or -not $url.StartsWith($blockPrefix) -or $url.IndexOfAny([char[]]@(32, 9, 10, 13, 34, 39, 96)) -ge 0) { return '{"ok":false,"why":"invalid"}' }
  if ($hwndStr -notmatch '^\d{1,20}$' -or $hwndStr -ne $script:lastHwnd) { return '{"ok":false,"why":"stale-window"}' }
  $h = [IntPtr][long]$hwndStr
  if ([MonBlockForeground]::GetForegroundWindow() -ne $h) { return '{"ok":false,"why":"focus-changed"}' }
  if ((Get-ProcName $h).ToLower() -notin $sameTab) { return '{"ok":false,"why":"browser"}' }
  if ([MonBlockForeground]::IdleMs() -lt 300) { return '{"ok":false,"why":"user-input"}' }
  try {
    $win = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $bar = Get-Bar $win
    if (-not $bar) { return '{"ok":false,"why":"no-bar"}' }
    $vp = $bar.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $orig = $vp.Current.Value
    $bar.SetFocus()
    $vp.SetValue($url)
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    $guard = ($focused -ne $null) -and [System.Windows.Automation.Automation]::Compare($focused, $bar) -and
      ($vp.Current.Value -like '*127.0.0.1:49152/blocked*') -and
      ([MonBlockForeground]::GetForegroundWindow() -eq $h) -and ([MonBlockForeground]::IdleMs() -ge 300)
    if (-not $guard) {
      try { $vp.SetValue($orig) } catch { }
      return '{"ok":false,"why":"guard"}'
    }
    if (-not [MonBlockForeground]::Enter()) { return '{"ok":false,"why":"sendinput"}' }
    $deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
    while ([DateTime]::UtcNow -lt $deadline) {
      Start-Sleep -Milliseconds 100
      if ((Get-DocUrl $win).StartsWith('http://127.0.0.1:49152/blocked')) { return '{"ok":true}' }
    }
    return '{"ok":false,"why":"not-confirmed"}'
  } catch { return '{"ok":false,"why":"uia-error"}' }
}
[Console]::Out.WriteLine('{"ready":true}'); [Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line -eq 'probe') {
    $h = [MonBlockForeground]::GetForegroundWindow()
    $sb = [Text.StringBuilder]::new(1024)
    [void][MonBlockForeground]::GetWindowText($h, $sb, 1024)
    $name = Get-ProcName $h
    $r = @{ proc = $name; title = $sb.ToString(); hwnd = $h.ToInt64().ToString() }
    $script:lastHwnd = $r.hwnd
    if ($uia -and $name.ToLower() -in $browsers) { $u = Get-Url $h; if ($u) { $r.url = $u } }
    [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress))
  } elseif ($line.StartsWith('navigate ')) {
    $parts = $line.Split(' ', 3)
    if ($parts.Count -eq 3) { [Console]::Out.WriteLine((Invoke-Navigate $parts[1] $parts[2])) } else { [Console]::Out.WriteLine('{"ok":false,"why":"invalid"}') }
  } else {
    [Console]::Out.WriteLine('{}')
  }
  [Console]::Out.Flush()
}
`;

/** Processo real: powershell.exe por caminho absoluto, sem o PSModulePath herdado (lição da F2/F3). */
export function defaultHelperSpawn(env: NodeJS.ProcessEnv = process.env): HelperChild {
  const childEnv = { ...env };
  delete childEnv.PSModulePath;
  const exe = path.win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(LOOP_SCRIPT, 'utf16le').toString('base64');
  return spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    env: childEnv,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  }) as unknown as HelperChild;
}

export interface ForegroundHelperOptions {
  spawnFn?: HelperSpawnFn;
  readyTimeoutMs?: number;
  probeTimeoutMs?: number;
  maxStartFailures?: number;
  /** Prazo do `navigate` (travas + SetValue + Enter + espera da página de bloqueio). Padrão 3 s. */
  navigateTimeoutMs?: number;
  /** Chamado uma vez quando a Camada 3 fica desligada (o app avisa a pessoa). */
  onUnavailable?: () => void;
  /** Chamado uma vez por execução quando o helper passa a travar seguido (5 timeouts). */
  onDegraded?: () => void;
  /** Timeouts seguidos para virar `degraded`. Padrão 5. */
  maxConsecutiveTimeouts?: number;
}

export class ForegroundHelper {
  private readonly spawnFn: HelperSpawnFn;
  private readonly readyTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly maxStartFailures: number;
  private readonly navigateTimeoutMs: number;
  private readonly onUnavailable?: () => void;
  private readonly onDegraded?: () => void;
  private readonly maxConsecutiveTimeouts: number;
  private consecutiveTimeouts = 0;
  private degradedNotified = false;
  private child: HelperChild | null = null;
  private ready: Promise<boolean> | null = null;
  private lineWaiter: ((line: string | null) => void) | null = null;
  private startFailures = 0;
  private state: HelperStatus = 'idle';
  private disposed = false;

  constructor(options: ForegroundHelperOptions = {}) {
    this.spawnFn = options.spawnFn ?? (() => defaultHelperSpawn());
    this.readyTimeoutMs = options.readyTimeoutMs ?? 10_000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 2_000;
    this.maxStartFailures = options.maxStartFailures ?? 3;
    this.navigateTimeoutMs = options.navigateTimeoutMs ?? 3_000;
    this.onUnavailable = options.onUnavailable;
    this.onDegraded = options.onDegraded;
    this.maxConsecutiveTimeouts = options.maxConsecutiveTimeouts ?? 5;
  }

  status(): HelperStatus {
    return this.state;
  }

  /** Fase 5.3: o loop chama depois do backoff para tentar de novo um helper desligado. */
  revive(): void {
    if (this.disposed || this.state !== 'unavailable') return;
    this.state = 'idle';
    this.startFailures = 0;
  }

  /** Conta pedidos sem resposta; uma resposta volta ao normal. */
  private recordResponse(answered: boolean): void {
    if (answered) {
      this.consecutiveTimeouts = 0;
      if (this.state === 'degraded') this.state = 'ready';
      return;
    }
    this.consecutiveTimeouts += 1;
    if (this.consecutiveTimeouts >= this.maxConsecutiveTimeouts && this.state === 'ready') {
      this.state = 'degraded';
      console.error(JSON.stringify({ level: 'error', event: 'layer3.helper_degraded', timeouts: this.consecutiveTimeouts }));
      if (!this.degradedNotified) {
        this.degradedNotified = true;
        this.onDegraded?.();
      }
    }
  }

  /** Processo e título da janela em primeiro plano; `null` se indisponível, travado ou resposta inválida. */
  async probe(): Promise<ForegroundProbe | null> {
    if (this.disposed || this.state === 'unavailable') return null;
    if (!(await this.ensureStarted())) return null;
    const line = await this.request('probe');
    this.recordResponse(line !== null);
    if (line === null) {
      this.stop(); // travado: o próximo probe recria
      return null;
    }
    try {
      const parsed = JSON.parse(line) as Partial<Record<keyof ForegroundProbe, unknown>>;
      if (typeof parsed.proc !== 'string' || typeof parsed.title !== 'string') return null;
      const result: ForegroundProbe = { proc: parsed.proc, title: parsed.title };
      if (typeof parsed.hwnd === 'string' && /^\d{1,20}$/.test(parsed.hwnd)) result.hwnd = parsed.hwnd;
      if (typeof parsed.url === 'string' && /^https?:\/\//i.test(parsed.url) && parsed.url.length <= 4096) result.url = parsed.url;
      return result;
    } catch {
      return null;
    }
  }

  /**
   * Página de bloqueio na mesma aba (A1): o helper confere as travas (mesma janela, foco na barra, sem
   * entrada recente), escreve a URL por UI Automation e envia um Enter. Pedido inválido nem chega ao helper.
   */
  async navigate(hwnd: string, url: string): Promise<NavigateResult> {
    if (!isValidNavigateRequest(hwnd, url)) return { ok: false, why: 'invalid' };
    if (this.disposed || this.state === 'unavailable') return { ok: false, why: 'unavailable' };
    if (!(await this.ensureStarted())) return { ok: false, why: 'unavailable' };
    const line = await this.request(`navigate ${hwnd} ${url}`, this.navigateTimeoutMs);
    this.recordResponse(line !== null);
    if (line === null) {
      this.stop(); // travado: o próximo uso recria
      return { ok: false, why: 'timeout' };
    }
    try {
      const parsed = JSON.parse(line) as Partial<NavigateResult>;
      if (parsed.ok === true) return { ok: true };
      return { ok: false, why: typeof parsed.why === 'string' ? parsed.why.slice(0, 40) : 'refused' };
    } catch {
      return { ok: false, why: 'bad-response' };
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private ensureStarted(): Promise<boolean> {
    if (this.ready) return this.ready;
    const child = this.spawnFn();
    this.child = child;
    // Decodificador em fluxo: um caractere multibyte do título pode vir partido entre dois chunks.
    const decoder = new StringDecoder('utf8');
    let buf = '';
    // Saída e saída do processo de um helper antigo (já substituído) são ignoradas: senão a morte
    // atrasada dele resolveria o handshake do novo como falha e o mataria.
    const isCurrent = () => this.child === child;
    child.stdout?.on('data', (chunk: Buffer) => {
      if (!isCurrent()) return;
      buf += decoder.write(chunk);
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.deliver(line);
      }
    });
    child.on('exit', () => {
      if (!isCurrent()) return;
      this.child = null;
      this.ready = null;
      this.deliver(null);
    });
    child.on('error', () => {
      if (isCurrent()) this.deliver(null);
    });

    this.ready = this.nextLine(this.readyTimeoutMs).then((line) => {
      if (line && line.includes('"ready":true')) {
        this.startFailures = 0;
        if (this.state !== 'degraded') this.state = 'ready'; // degraded só sai com uma resposta

        return true;
      }
      this.stop();
      this.startFailures += 1;
      if (this.startFailures >= this.maxStartFailures) {
        this.state = 'unavailable';
        console.error('[monBlock] Camada 3 desligada: o helper do Windows não iniciou (PowerShell restrito/AppLocker?).');
        this.onUnavailable?.();
      }
      return false;
    });
    return this.ready;
  }

  private request(cmd: string, timeoutMs: number = this.probeTimeoutMs): Promise<string | null> {
    const pending = this.nextLine(timeoutMs);
    this.child?.stdin?.write(`${cmd}\n`);
    return pending;
  }

  private nextLine(timeoutMs: number): Promise<string | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.lineWaiter = null;
        resolve(null);
      }, timeoutMs);
      this.lineWaiter = (line) => {
        clearTimeout(timer);
        this.lineWaiter = null;
        resolve(line);
      };
    });
  }

  private deliver(line: string | null): void {
    this.lineWaiter?.(line);
  }

  private stop(): void {
    const child = this.child;
    this.child = null;
    this.ready = null;
    if (child) {
      try {
        child.stdin?.end();
      } catch {
        // stdin já fechado
      }
      child.kill();
    }
  }
}
