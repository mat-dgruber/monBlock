import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PREDEFINED_CATEGORIES } from '../../src/domain/categories.js';
import type { RuleEngineState } from '../../src/domain/rule-engine.js';
import {
  WindowsBrowserTabAdapter,
  WindowsBrowserWatcher,
  cleanBrowserTitle,
  readWindowsDefaultBrowser,
  type ActiveTabSnapshot,
  type BrowserTabAdapter,
} from '../../src/enforcers/windows-watcher.js';

const adult: RuleEngineState = { enabledCategories: ['adult'], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false };

class Fake implements BrowserTabAdapter {
  tab: ActiveTabSnapshot | null = null;
  redirects: string[] = [];
  async getActiveTab() {
    return this.tab;
  }
  /** Abre aba nova (como o `openExternal`): respeita `allowNewTab=false` do limite. */
  async redirectActiveTab(_b: string, url: string, opts: { allowNewTab?: boolean } = {}) {
    if (opts.allowNewTab === false) return false;
    this.redirects.push(url);
    return true;
  }
}

describe('cleanBrowserTitle (W7)', () => {
  it.each([
    ['Pornhub - Google Chrome', 'Pornhub'],
    ['Pornhub e mais 2 páginas - Microsoft​ Edge', 'Pornhub'],
    ['Vídeos — Mozilla Firefox', 'Vídeos'],
    ['Busca - Brave', 'Busca'],
    ['Notícias - Vivaldi', 'Notícias'],
    ['Página - Opera', 'Página'],
    ['Sem sufixo', 'Sem sufixo'],
    // Título real capturado no Edge desta máquina (perfil + abas + espaço de largura zero):
    ['Pornhub videos teste monBlock e mais 1 página - Perfil 1 — Microsoft​ Edge', 'Pornhub videos teste monBlock'],
    ['Vídeo - YouTube — Microsoft​ Edge', 'Vídeo - YouTube'],
    ['Notícias - Chromium', 'Notícias'],
    ['Notícias - Arc', 'Notícias'],
    ['Notícias - Dia', 'Notícias'],
  ])('%s → %s', (raw, clean) => {
    expect(cleanBrowserTitle(raw)).toBe(clean);
  });
});

describe('WindowsBrowserWatcher por título (W7)', () => {
  it('"Pornhub - Google Chrome" com a categoria adulto ativa bloqueia e redireciona com o rótulo da regra', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = { browser: 'chrome', url: '', title: 'Pornhub - Google Chrome' };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    const res = await watcher.inspectOnce(1000);

    // Assert
    expect(res.blocked).toBe(true);
    expect(adapter.redirects).toHaveLength(1);
    const url = new URL(adapter.redirects[0]);
    expect(url.origin + url.pathname).toBe('http://127.0.0.1:49152/blocked');
    // Sem domínio identificável não vai `domain` (o rótulo viraria o endereço do pedido de liberação).
    expect(url.searchParams.has('domain')).toBe(false);
    expect(url.searchParams.get('rule')).toBe(res.ruleLabel);
    expect(url.searchParams.get('reason')).toBe(res.reason);
  });

  it('a própria página de bloqueio nunca é avaliada, nem com a palavra-chave "monblock"', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = { browser: 'dia', url: '', title: 'Página pausada — monBlock' };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => ({ ...adult, keywords: ['monblock'] }) });

    // Act
    const res = await watcher.inspectOnce(1000);

    // Assert
    expect(res.blocked).toBe(false);
    expect(adapter.redirects).toEqual([]);
  });

  it('título que começa por domínio IDN bloqueado é avaliado como domínio', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = { browser: 'chrome', url: '', title: 'apostas-ação.com.br - Jogos - Google Chrome' };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => ({ ...adult, enabledCategories: [], blockedDomains: ['apostas-ação.com.br'] }) });

    // Act
    const res = await watcher.inspectOnce(1000);

    // Assert
    expect(res.blocked).toBe(true);
    expect(res.domain).toBe('apostas-ação.com.br');
    expect(adapter.redirects).toHaveLength(1);
  });

  it('outra regra no mesmo navegador, dentro do cooldown, redireciona normalmente', async () => {
    // Arrange
    const adapter = new Fake();
    const rules = { ...adult, keywords: ['cassino'] };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => rules });

    // Act
    adapter.tab = { browser: 'chrome', url: '', title: 'Pornhub - Google Chrome' };
    await watcher.inspectOnce(1000);
    adapter.tab = { browser: 'chrome', url: '', title: 'Melhor cassino online - Google Chrome' };
    await watcher.inspectOnce(2000);

    // Assert
    expect(adapter.redirects).toHaveLength(2);
  });

  it('redirecionamento que falhou não conta o intervalo: o próximo ciclo tenta de novo', async () => {
    // Arrange
    let ok = false;
    const opened: string[] = [];
    const adapter: BrowserTabAdapter = {
      getActiveTab: async () => ({ browser: 'chrome', url: '', title: 'Pornhub - Google Chrome' }),
      redirectActiveTab: async (_b, url) => {
        opened.push(url);
        return ok;
      },
    };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    await watcher.inspectOnce(1000);
    ok = true;
    await watcher.inspectOnce(2500);
    await watcher.inspectOnce(4000);

    // Assert
    expect(opened).toHaveLength(2);
  });

  it('título que começa com um domínio é avaliado como domínio (bet365.com - Apostas)', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = { browser: 'msedge', url: '', title: 'bet365.com - Apostas - Microsoft Edge' };
    const rules = { ...adult, enabledCategories: [], blockedDomains: ['bet365.com'] };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => rules });

    // Act
    const res = await watcher.inspectOnce(1000);

    // Assert
    expect(res.blocked).toBe(true);
    expect(res.domain).toBe('bet365.com');
  });

  it('nenhuma frase legítima vira bloqueio por título', async () => {
    // Arrange
    const all = { ...adult, enabledCategories: PREDEFINED_CATEGORIES.map((c) => c.id) };
    const titles = fs
      .readFileSync('tests/domain/fixtures/frases-legitimas.tsv', 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.split('\t')[1]);
    const adapter = new Fake();
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => all, redirectCooldownMs: 0 });

    // Act
    const blocked: string[] = [];
    let t = 0;
    for (const title of titles) {
      adapter.tab = { browser: 'chrome', url: '', title: `${title} - Google Chrome` };
      t += 1000;
      const r = await watcher.inspectOnce(t);
      if (r.blocked && r.reason === 'KEYWORD') blocked.push(`${title} -> ${r.ruleLabel}`);
    }

    // Assert
    expect(blocked).toEqual([]);
  });

  it('"Nova guia" e título vazio não fazem nada', async () => {
    // Arrange
    const adapter = new Fake();
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    adapter.tab = { browser: 'chrome', url: '', title: 'Nova guia - Google Chrome' };
    const a = await watcher.inspectOnce(1000);
    adapter.tab = { browser: 'chrome', url: '', title: '' };
    const b = await watcher.inspectOnce(2000);

    // Assert
    expect(a.blocked).toBe(false);
    expect(b.blocked).toBe(false);
    expect(adapter.redirects).toEqual([]);
  });

  it('sem domínio, só o grant * libera', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = { browser: 'chrome', url: '', title: 'Pornhub - Google Chrome' };
    const withDomainGrant = new WindowsBrowserWatcher({ adapter, getRules: () => adult, initialGrants: [{ target: 'pornhub.com', expiresAtMs: 99_999 }] });
    const withWildcard = new WindowsBrowserWatcher({ adapter, getRules: () => adult, initialGrants: [{ target: '*', expiresAtMs: 99_999 }] });

    // Act
    const a = await withDomainGrant.inspectOnce(1000);
    const b = await withWildcard.inspectOnce(1000);

    // Assert
    expect(a.blocked).toBe(true);
    expect(b.blocked).toBe(false);
    expect(b.grantedTemporary).toBe(true);
  });

  it('o mesmo título não redireciona de novo antes de 10 s (anti-loop)', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = { browser: 'chrome', url: '', title: 'Pornhub - Google Chrome' };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    await watcher.inspectOnce(1000);
    await watcher.inspectOnce(3000);
    await watcher.inspectOnce(12_000);

    // Assert
    expect(adapter.redirects).toHaveLength(2);
  });

  it('o título que muda depois do redirecionamento ("e mais 1 página") não abre outra aba no mesmo intervalo', async () => {
    // Arrange
    const adapter = new Fake();
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    adapter.tab = { browser: 'msedge', url: '', title: 'Pornhub videos — Microsoft​ Edge' };
    await watcher.inspectOnce(1000);
    adapter.tab = { browser: 'msedge', url: '', title: 'Pornhub videos e mais 1 página - Perfil 1 — Microsoft​ Edge' };
    // Dentro do cooldown de 3 s (fase C): o título novo é a mesma regra, não abre outra aba.
    await watcher.inspectOnce(2500);
    await watcher.inspectOnce(3900);

    // Assert
    expect(adapter.redirects).toHaveLength(1);
  });
});

describe('WindowsBrowserTabAdapter com helper persistente (W6, W11a)', () => {
  it('mapeia o processo do helper para o navegador e devolve o título da janela', async () => {
    // Arrange
    const adapter = new WindowsBrowserTabAdapter({ helper: { probe: async () => ({ proc: 'msedge', title: 'Google - Microsoft Edge' }) } });

    // Act
    const tab = await adapter.getActiveTab();

    // Assert
    expect(tab).toEqual({ browser: 'msedge', url: '', title: 'Google - Microsoft Edge' });
  });

  it('reconhece o Dia (processo "Dia", título sem sufixo), visto como navegador padrão no teste real', async () => {
    // Arrange
    const adapter = new WindowsBrowserTabAdapter({ helper: { probe: async () => ({ proc: 'Dia', title: 'Página pausada — monBlock' }) } });

    // Act
    const tab = await adapter.getActiveTab();

    // Assert
    expect(tab).toEqual({ browser: 'dia', url: '', title: 'Página pausada — monBlock' });
  });

  it('processo que não é navegador, ou helper sem resposta, devolve null', async () => {
    expect(await new WindowsBrowserTabAdapter({ helper: { probe: async () => ({ proc: 'cmd', title: 'Prompt' }) } }).getActiveTab()).toBeNull();
    expect(await new WindowsBrowserTabAdapter({ helper: { probe: async () => null } }).getActiveTab()).toBeNull();
  });

  it('redireciona por openExternal com a URL inteira (& e , preservados)', async () => {
    // Arrange
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: { probe: async () => null }, openExternal });
    const url = 'http://127.0.0.1:49152/blocked?domain=a.com&reason=CATEGORY&rule=Categoria%3A%20Adulto,x';

    // Act
    const ok = await adapter.redirectActiveTab('chrome', url);

    // Assert
    expect(ok).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(url);
  });

  it('recusa redirecionar para outra origem', async () => {
    // Arrange
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: { probe: async () => null }, openExternal });

    // Act / Assert
    await expect(adapter.redirectActiveTab('chrome', 'https://malicioso.example/')).rejects.toThrow(/URL de redirecionamento inválida/);
    await expect(adapter.redirectActiveTab('chrome', 'http://127.0.0.1:49152.evil.example/blocked')).rejects.toThrow(/URL de redirecionamento inválida/);
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe('Cooldown de 3 s e limite de 3 redirecionamentos por minuto (plano 2026-11-29 v2, fase C)', () => {
  const pornTab: ActiveTabSnapshot = { browser: 'dia', url: '', title: 'Free Porn Videos - Dia' };

  it('a mesma regra volta a redirecionar depois de 3 s (página de bloqueio fechada com a aba original na frente)', async () => {
    // Arrange
    const adapter = new Fake();
    adapter.tab = pornTab;
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    await watcher.inspectOnce(1000);
    await watcher.inspectOnce(3500); // 2,5 s depois: ainda no intervalo
    await watcher.inspectOnce(4100); // 3,1 s depois: redireciona de novo

    // Assert
    expect(adapter.redirects).toHaveLength(2);
  });

  /** Navegador em primeiro plano diferente do padrão: a página de bloqueio abre no outro e não vem para a frente. */
  class FakeOtherDefault extends Fake {
    isDefaultBrowser() {
      return false;
    }
  }

  it('navegador em primeiro plano não é o padrão: no máximo 3 redirecionamentos por minuto (sem enxurrada de abas)', async () => {
    // Arrange: o título continua bloqueado, porque a aba nova abre no outro navegador.
    const adapter = new FakeOtherDefault();
    adapter.tab = pornTab;
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act: um ciclo a cada 3,1 s por 30 s.
    for (let t = 0; t <= 30_000; t += 3100) await watcher.inspectOnce(t);

    // Assert
    expect(adapter.redirects).toHaveLength(3);
  });

  it('navegador em primeiro plano é o padrão: sem limite, mesmo fechando a página em menos de 1 s (teste real no Dia)', async () => {
    // Arrange: a vigia só vê a aba ruim, porque a página de bloqueio some antes do próximo ciclo.
    const adapter = new (class extends Fake {
      isDefaultBrowser() {
        return true;
      }
    })();
    adapter.tab = pornTab;
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    for (let t = 0; t <= 30_000; t += 3100) await watcher.inspectOnce(t);

    // Assert: um redirecionamento a cada ciclo depois do cooldown (10 ciclos em 30 s).
    expect(adapter.redirects).toHaveLength(10);
  });

  it('navegador padrão desconhecido: sem limite (deixar a aba bloqueada à vista é pior que abas extras)', async () => {
    // Arrange: o Fake não implementa isDefaultBrowser.
    const adapter = new Fake();
    adapter.tab = pornTab;
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    for (let t = 0; t <= 30_000; t += 3100) await watcher.inspectOnce(t);

    // Assert
    expect(adapter.redirects).toHaveLength(10);
  });

  it('o limite é por janela deslizante: depois de 1 minuto do primeiro, volta a redirecionar', async () => {
    // Arrange
    const adapter = new FakeOtherDefault();
    adapter.tab = pornTab;
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act
    for (const t of [0, 3100, 6200, 9300]) await watcher.inspectOnce(t);
    const heldAfterThree = adapter.redirects.length;
    await watcher.inspectOnce(60_100);

    // Assert
    expect(heldAfterThree).toBe(3);
    expect(adapter.redirects).toHaveLength(4);
  });

  it('o limite é por regra: outra regra no mesmo minuto não fica presa', async () => {
    // Arrange
    const adapter = new FakeOtherDefault();
    const rules = { ...adult, keywords: ['cassino'] };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => rules });

    // Act
    adapter.tab = pornTab;
    for (const t of [0, 3100, 6200, 9300]) await watcher.inspectOnce(t);
    adapter.tab = { browser: 'dia', url: '', title: 'Melhor cassino online - Dia' };
    await watcher.inspectOnce(9600);

    // Assert
    expect(adapter.redirects).toHaveLength(4);
  });
});

describe('Navegador padrão do Windows (para o limite de redirecionamentos)', () => {
  it('lê o executável do comando de abertura do ProgId de https (Dia da Store)', () => {
    // Arrange: saídas reais do reg.exe nesta máquina (pt-BR).
    const userChoice = '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice\r\n    ProgId    REG_SZ    AppX06t8cqx9d904cfge7fcsqyy8ctnn6t1s\r\n\r\n';
    const command = '\r\nHKEY_CLASSES_ROOT\\AppX06t8cqx9d904cfge7fcsqyy8ctnn6t1s\\shell\\open\\command\r\n    (Padrão)    REG_SZ    "C:\\Program Files\\WindowsApps\\TheBrowserCompany.Dia_1.7.4.2_x64__ttt1ap7aakyb4\\Dia.exe"\r\n\r\n';
    const reg = vi.fn((args: string[]) => (args[1].endsWith('UserChoice') ? userChoice : command));

    // Act
    const browser = readWindowsDefaultBrowser(reg);

    // Assert
    expect(browser).toBe('dia');
    expect(reg).toHaveBeenCalledWith(['query', 'HKCR\\AppX06t8cqx9d904cfge7fcsqyy8ctnn6t1s\\shell\\open\\command', '/ve']);
  });

  it('comando com argumentos e sem aspas (Chrome: ... chrome.exe --single-argument %1)', () => {
    const reg = (args: string[]) =>
      args[1].endsWith('UserChoice')
        ? '    ProgId    REG_SZ    ChromeHTML\r\n'
        : '    (Default)    REG_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --single-argument %1\r\n';
    expect(readWindowsDefaultBrowser(reg)).toBe('chrome');
  });

  it('erro no reg.exe ou saída inesperada: desconhecido (null)', () => {
    expect(readWindowsDefaultBrowser(() => { throw new Error('ERRO'); })).toBeNull();
    expect(readWindowsDefaultBrowser(() => 'nada aqui')).toBeNull();
  });

  it('o adaptador compara o navegador em primeiro plano com o padrão (cache de 60 s)', () => {
    // Arrange
    let now = 0;
    const read = vi.fn(() => 'dia');
    const adapter = new WindowsBrowserTabAdapter({ helper: { probe: async () => null }, defaultBrowser: read, now: () => now });

    // Act / Assert
    expect(adapter.isDefaultBrowser('dia')).toBe(true);
    expect(adapter.isDefaultBrowser('chrome')).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    now = 61_000;
    adapter.isDefaultBrowser('dia');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('sem leitor ou leitura desconhecida: null', () => {
    expect(new WindowsBrowserTabAdapter({ helper: { probe: async () => null } }).isDefaultBrowser('dia')).toBeNull();
    expect(new WindowsBrowserTabAdapter({ helper: { probe: async () => null }, defaultBrowser: () => null }).isDefaultBrowser('dia')).toBeNull();
  });
});
