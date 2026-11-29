import { describe, expect, it, vi } from 'vitest';
import { ensureDataDirAcl, isPrivileged, shouldCheckBrowserProfile } from '../../src/daemon/entry.js';
import { systemExe } from '../../src/enforcers/windows-system-exe.js';

const whoamiOut = (integritySid: string) =>
  [
    'INFORMAÇÕES DE GRUPO',
    'Nome do Grupo                          Tipo           SID          Atributos',
    'Todos                                  Grupo conhecido S-1-1-0     Grupo obrigatório',
    `Rótulo Obrigatório\\Nível Obrigatório  Rótulo         ${integritySid}`,
  ].join('\r\n');

describe('isPrivileged (W1)', () => {
  it('Windows como SYSTEM (S-1-16-16384) é privilegiado, chamando o whoami por caminho absoluto', () => {
    // Arrange
    const execFn = vi.fn(() => whoamiOut('S-1-16-16384'));

    // Act
    const result = isPrivileged('win32', execFn, { SystemRoot: 'C:\\Windows' });

    // Assert
    expect(result).toBe(true);
    expect(execFn).toHaveBeenCalledWith('C:\\Windows\\System32\\whoami.exe', ['/groups'], expect.objectContaining({ timeout: 5000 }));
  });

  it('Windows elevado (High, S-1-16-12288) é privilegiado', () => {
    expect(isPrivileged('win32', () => whoamiOut('S-1-16-12288'), {})).toBe(true);
  });

  it('Windows sem elevação (Medium, S-1-16-8192) não é privilegiado', () => {
    expect(isPrivileged('win32', () => whoamiOut('S-1-16-8192'), {})).toBe(false);
  });

  it('erro do whoami (AppLocker, ausente) falha fechado', () => {
    expect(
      isPrivileged(
        'win32',
        () => {
          throw new Error('ENOENT');
        },
        {}
      )
    ).toBe(false);
  });

  it('POSIX usa o uid 0', () => {
    expect(isPrivileged('linux', undefined, {}, () => 0)).toBe(true);
    expect(isPrivileged('darwin', undefined, {}, () => 501)).toBe(false);
  });
});

describe('shouldCheckBrowserProfile', () => {
  it('só no macOS privilegiado (no Windows acusaria drift falso)', () => {
    expect(shouldCheckBrowserProfile('darwin', true)).toBe(true);
    expect(shouldCheckBrowserProfile('darwin', false)).toBe(false);
    expect(shouldCheckBrowserProfile('win32', true)).toBe(false);
    expect(shouldCheckBrowserProfile('linux', true)).toBe(false);
  });
});

describe('systemExe (fase 4.4)', () => {
  it('resolve ferramentas conhecidas em %SystemRoot%\\System32, nunca pelo PATH', () => {
    const env = { SystemRoot: 'D:\\Win' };
    expect(systemExe('reg', env)).toBe('D:\\Win\\System32\\reg.exe');
    expect(systemExe('ICACLS.exe', env)).toBe('D:\\Win\\System32\\icacls.exe');
    expect(systemExe('powershell', env)).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('SystemRoot ausente ou relativo cai em C:\\Windows; caminho absoluto passa intacto', () => {
    expect(systemExe('ipconfig', {})).toBe('C:\\Windows\\System32\\ipconfig.exe');
    expect(systemExe('reg', { SystemRoot: 'evil' })).toBe('C:\\Windows\\System32\\reg.exe');
    expect(systemExe('C:\\x\\tool.exe', {})).toBe('C:\\x\\tool.exe');
  });
});

describe('ensureDataDirAcl (W20 + fase 4.2)', () => {
  const dir = 'C:\\ProgramData\\monBlock';
  const env = { SystemRoot: 'C:\\Windows' };
  const icacls = 'C:\\Windows\\System32\\icacls.exe';
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const safe = ['O:S-1-5-32-544', 'A:S-1-5-18', 'A:S-1-5-32-544', 'O:S-1-5-18', 'A:S-1-5-18'].join('\r\n');

  /** Leitura 1 = `first`; depois da correção, `after`. Grava as chamadas. */
  const fake = (first: string, after = safe) => {
    const calls: string[][] = [];
    let reads = 0;
    const execFn = vi.fn((file: string, args: string[]) => {
      calls.push([file, ...args]);
      if (file === icacls) return '';
      reads += 1;
      return reads === 1 ? first : after;
    });
    return { calls, execFn };
  };

  it('dono e ACEs só de SYSTEM e Administradores, em todos os itens: ok, sem alterar nada', () => {
    // Arrange
    const { execFn } = fake(safe);

    // Act
    const result = ensureDataDirAcl(dir, execFn, env, () => true);

    // Assert
    expect(result).toBe('ok');
    expect(execFn).toHaveBeenCalledTimes(1);
  });

  it('ACE de Users num filho: dono BA, DACL restrita na raiz e filhos resetados para a herança (fixed)', () => {
    // Arrange
    const { calls, execFn } = fake(`${safe}\r\nO:S-1-5-18\r\nA:S-1-5-32-545`);

    // Act
    const result = ensureDataDirAcl(dir, execFn, env, () => true);

    // Assert
    expect(result).toBe('fixed');
    const icaclsCalls = calls.filter((c) => c[0] === icacls);
    expect(icaclsCalls).toEqual([
      [icacls, dir, '/setowner', '*S-1-5-32-544', '/T', '/C', '/Q'],
      [icacls, dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)(F)', '*S-1-5-32-544:(OI)(CI)(F)', '/remove:g', '*S-1-5-32-545', '*S-1-1-0', '*S-1-5-11'],
      [icacls, `${dir}\\*`, '/reset', '/T', '/C', '/Q'],
    ]);
  });

  it('pasta pré-criada pela pessoa (dono = usuário comum) é insegura mesmo com ACEs certos', () => {
    // Arrange
    const { calls, execFn } = fake('O:S-1-5-21-1-2-3-1001\r\nA:S-1-5-18\r\nA:S-1-5-32-544');

    // Act
    const result = ensureDataDirAcl(dir, execFn, env, () => false);

    // Assert
    expect(result).toBe('fixed');
    expect(calls.some((c) => c[0] === icacls && c.includes('/setowner'))).toBe(true);
    expect(calls.some((c) => c.includes('/reset'))).toBe(false); // sem filhos, nada de `\*`
  });

  it('qualquer SID fora da lista de permissão é inseguro (não só Users/Everyone)', () => {
    // Arrange: CREATOR OWNER e uma conta qualquer continuam depois da correção
    const bad = 'O:S-1-5-18\r\nA:S-1-5-18\r\nA:S-1-5-21-9-9-9-1002';
    const { execFn } = fake(bad, bad);

    // Act
    const result = ensureDataDirAcl(dir, execFn, env, () => false);

    // Assert
    expect(result).toBe('failed');
  });

  it('saída vazia ou fora do formato falha fechado (sem prova de dono)', () => {
    expect(ensureDataDirAcl(dir, fake('', '').execFn, env, () => false)).toBe('failed');
    expect(ensureDataDirAcl(dir, fake('S-1-5-18', 'S-1-5-18').execFn, env, () => false)).toBe('failed');
  });

  it('erro ao ler a ACL falha fechado', () => {
    expect(
      ensureDataDirAcl(
        dir,
        () => {
          throw new Error('CLM');
        },
        env
      )
    ).toBe('failed');
  });

  it('lê por SID com o powershell absoluto, da raiz e de tudo abaixo, e escapa aspas simples', () => {
    // Arrange
    const execFn = vi.fn(() => safe);

    // Act
    ensureDataDirAcl("C:\\Pro'gram", execFn, env);

    // Assert
    const [file, args] = execFn.mock.calls[0] as unknown as [string, string[]];
    expect(file).toBe(ps);
    const script = args.join(' ');
    expect(script).toContain("[IO.DirectoryInfo]::new('C:\\Pro''gram')");
    expect(script).toContain('AllDirectories');
    expect(script).toContain('GetOwner');
    expect(script).toContain('SecurityIdentifier');
    expect(script).not.toContain('Get-Acl');
  });
});
