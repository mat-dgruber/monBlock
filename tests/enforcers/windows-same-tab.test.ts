/**
 * @file windows-same-tab.test.ts
 * @description Caminho A1 (plano 2026-11-29 v2, seção 10): URL real por UI Automation e página de bloqueio na
 * mesma aba no Chrome/Edge/Brave pelo comando `navigate` do helper; Dia e falhas caem no `openExternal`.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { RuleEngineState } from '../../src/domain/rule-engine.js';
import { ForegroundHelper, type HelperChild } from '../../src/enforcers/windows-foreground-helper.js';
import { WindowsBrowserTabAdapter, WindowsBrowserWatcher, type ForegroundSource } from '../../src/enforcers/windows-watcher.js';

const BLOCK_URL = 'http://127.0.0.1:49152/blocked?domain=bet365.com&reason=CUSTOM_DOMAIN&rule=x';

/** Helper falso: responde `probe` e `navigate` com as linhas dadas. */
class FakeChild extends EventEmitter implements HelperChild {
  stdout = new EventEmitter();
  writes: string[] = [];
  stdin = {
    write: (s: string) => {
      this.writes.push(s);
      const out = s === 'probe\n' ? this.probeOut : s.startsWith('navigate ') ? this.navOut : null;
      if (out !== null) setTimeout(() => this.stdout.emit('data', Buffer.from(`${out}\r\n`)), 1);
      return true;
    },
    end: () => {},
  };
  /** `navOut` null = o helper não responde ao `navigate` (travado). */
  constructor(public probeOut: string, public navOut: string | null = '{"ok":true}') {
    super();
    setTimeout(() => this.stdout.emit('data', Buffer.from('{"ready":true}\r\n')), 1);
  }
  kill() {
    this.emit('exit', null);
    return true;
  }
}

describe('ForegroundHelper: URL e hwnd no probe', () => {
  it('devolve hwnd e url quando o helper os traz', async () => {
    const child = new FakeChild('{"proc":"chrome","title":"Apostas","hwnd":"123456","url":"https://bet365.com/x"}');
    const helper = new ForegroundHelper({ spawnFn: () => child });
    expect(await helper.probe()).toEqual({ proc: 'chrome', title: 'Apostas', hwnd: '123456', url: 'https://bet365.com/x' });
  });

  it('url que não é http(s) ou hwnd que não é número são descartados (o resto do probe vale)', async () => {
    const child = new FakeChild('{"proc":"chrome","title":"A","hwnd":"12; rm","url":"javascript:alert(1)"}');
    const helper = new ForegroundHelper({ spawnFn: () => child });
    expect(await helper.probe()).toEqual({ proc: 'chrome', title: 'A' });
  });
});

describe('ForegroundHelper: comando navigate', () => {
  it('envia "navigate <hwnd> <url>" e devolve a resposta do helper', async () => {
    // Arrange
    const child = new FakeChild('{"proc":"chrome","title":"A"}', '{"ok":true}');
    const helper = new ForegroundHelper({ spawnFn: () => child });

    // Act
    const res = await helper.navigate('123456', BLOCK_URL);

    // Assert
    expect(res).toEqual({ ok: true });
    expect(child.writes).toContain(`navigate 123456 ${BLOCK_URL}\n`);
  });

  it('recusa no próprio app, sem escrever no helper, URL fora da página de bloqueio, com quebra de linha ou aspas, longa demais, ou hwnd inválido', async () => {
    // Arrange
    const child = new FakeChild('{"proc":"chrome","title":"A"}');
    const helper = new ForegroundHelper({ spawnFn: () => child });

    // Act
    const results = [
      await helper.navigate('123', 'https://malicioso.example/'),
      await helper.navigate('123', `${BLOCK_URL}\nprobe`),
      await helper.navigate('123', `${BLOCK_URL}"x`),
      await helper.navigate('123', `${BLOCK_URL}${'a'.repeat(2100)}`),
      await helper.navigate('12 3', BLOCK_URL),
    ];

    // Assert
    expect(results.every((r) => r.ok === false && r.why === 'invalid')).toBe(true);
    expect(child.writes.filter((w) => w.startsWith('navigate'))).toEqual([]);
  });

  it('resposta do helper com ok:false traz o motivo', async () => {
    const child = new FakeChild('{"proc":"chrome","title":"A"}', '{"ok":false,"why":"user-input"}');
    const helper = new ForegroundHelper({ spawnFn: () => child });
    expect(await helper.navigate('1', BLOCK_URL)).toEqual({ ok: false, why: 'user-input' });
  });

  it('sem resposta no prazo: ok:false (timeout) e o helper é recriado no próximo uso', async () => {
    const child = new FakeChild('{"proc":"chrome","title":"A"}', null);
    const helper = new ForegroundHelper({ spawnFn: () => child, navigateTimeoutMs: 30 });
    expect(await helper.navigate('1', BLOCK_URL)).toEqual({ ok: false, why: 'timeout' });
  });
});

/** Fonte falsa para o adaptador. */
const source = (probe: { proc: string; title: string; hwnd?: string; url?: string }, nav?: { ok: boolean; why?: string }) => {
  const navigate = vi.fn(async () => nav ?? { ok: true });
  const src: ForegroundSource = { probe: async () => probe, navigate };
  return { src, navigate };
};

describe('WindowsBrowserTabAdapter: mesma aba (A1)', () => {
  it('getActiveTab traz a URL lida por UIA', async () => {
    const { src } = source({ proc: 'Dia', title: 'Apostas', hwnd: '9', url: 'https://bet365.com/x' });
    const adapter = new WindowsBrowserTabAdapter({ helper: src });
    expect(await adapter.getActiveTab()).toEqual({ browser: 'dia', url: 'https://bet365.com/x', title: 'Apostas' });
  });

  it('Chrome, Edge e Brave: navega na mesma aba pelo helper, sem abrir aba nova', async () => {
    for (const proc of ['chrome', 'msedge', 'brave']) {
      // Arrange
      const { src, navigate } = source({ proc, title: 'Apostas', hwnd: '77' });
      const openExternal = vi.fn(async () => {});
      const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal });
      await adapter.getActiveTab();

      // Act
      const ok = await adapter.redirectActiveTab(proc, BLOCK_URL);

      // Assert
      expect(ok).toBe('same-tab');
      expect(navigate).toHaveBeenCalledWith('77', BLOCK_URL);
      expect(openExternal).not.toHaveBeenCalled();
    }
  });

  it('recusa passageira (digitação recente): não abre aba nova; tenta a mesma aba de novo no próximo ciclo (teste real no Brave)', async () => {
    // Arrange: 1ª tentativa recusada porque a pessoa acabou de apertar Enter; a 2ª passa.
    const navigate = vi.fn().mockResolvedValueOnce({ ok: false, why: 'user-input' }).mockResolvedValueOnce({ ok: true });
    const src: ForegroundSource = { probe: async () => ({ proc: 'brave', title: 'pornhub.com - Brave', hwnd: '77' }), navigate };
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal });
    await adapter.getActiveTab();

    // Act
    const first = await adapter.redirectActiveTab('brave', BLOCK_URL);
    const second = await adapter.redirectActiveTab('brave', BLOCK_URL);

    // Assert
    expect(first).toBe(false);
    expect(second).toBe('same-tab');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('recusas passageiras seguidas: na 3ª tentativa cai na aba nova (a página de bloqueio não pode ficar sem aparecer)', async () => {
    const { src } = source({ proc: 'chrome', title: 'Apostas', hwnd: '77' }, { ok: false, why: 'guard' });
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal });
    await adapter.getActiveTab();

    const results = [
      await adapter.redirectActiveTab('chrome', BLOCK_URL),
      await adapter.redirectActiveTab('chrome', BLOCK_URL),
      await adapter.redirectActiveTab('chrome', BLOCK_URL),
    ];

    expect(results).toEqual([false, false, true]);
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it('recusa definitiva (sem UIA, navegador fora da lista, helper indisponível): aba nova na hora', async () => {
    for (const why of ['no-uia', 'browser', 'unavailable', 'invalid']) {
      const { src } = source({ proc: 'chrome', title: 'Apostas', hwnd: '77' }, { ok: false, why });
      const openExternal = vi.fn(async () => {});
      const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal });
      await adapter.getActiveTab();
      expect(await adapter.redirectActiveTab('chrome', BLOCK_URL)).toBe(true);
      expect(openExternal).toHaveBeenCalledTimes(1);
    }
  });

  it('Dia (barra sem ValuePattern): aba nova, sem tentar navigate', async () => {
    const { src, navigate } = source({ proc: 'Dia', title: 'Apostas', hwnd: '77' });
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal });
    await adapter.getActiveTab();

    await adapter.redirectActiveTab('dia', BLOCK_URL);
    expect(navigate).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith(BLOCK_URL);
  });

  it('interruptor sameTab=false ou sem hwnd conhecido: aba nova', async () => {
    const a = source({ proc: 'chrome', title: 'Apostas', hwnd: '77' });
    const off = new WindowsBrowserTabAdapter({ helper: a.src, openExternal: async () => {}, sameTab: false });
    await off.getActiveTab();
    await off.redirectActiveTab('chrome', BLOCK_URL);
    expect(a.navigate).not.toHaveBeenCalled();

    const b = source({ proc: 'chrome', title: 'Apostas' });
    const noHwnd = new WindowsBrowserTabAdapter({ helper: b.src, openExternal: async () => {} });
    await noHwnd.getActiveTab();
    await noHwnd.redirectActiveTab('chrome', BLOCK_URL);
    expect(b.navigate).not.toHaveBeenCalled();
  });
});

describe('Limite de redirecionamentos só conta aba nova (teste real no Brave, 2026-11-29)', () => {
  it('Brave fora do padrão com a mesma aba funcionando: sem limite (a 4ª abertura no minuto também é bloqueada)', async () => {
    // Arrange: o Brave não é o padrão (o Dia é), mas o navigate troca a própria aba: não há enxurrada.
    const { src, navigate } = source({ proc: 'brave', title: 'pornhub.com - Brave', hwnd: '5', url: 'https://pornhub.com/' });
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal, defaultBrowser: () => 'dia' });
    const adult: RuleEngineState = { enabledCategories: ['adult'], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    // Act: 4 aberturas em 30 s (como no teste real: 06 s, 15 s, 24 s, 34 s).
    for (const t of [6000, 15_000, 24_000, 34_000]) await watcher.inspectOnce(t);

    // Assert
    expect(navigate).toHaveBeenCalledTimes(4);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('quando cai na aba nova (navigate recusado) num navegador fora do padrão, o limite de 3 por minuto continua', async () => {
    const { src } = source({ proc: 'brave', title: 'pornhub.com - Brave', hwnd: '5', url: 'https://pornhub.com/' }, { ok: false, why: 'no-uia' });
    const openExternal = vi.fn(async () => {});
    const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal, defaultBrowser: () => 'dia' });
    const adult: RuleEngineState = { enabledCategories: ['adult'], blockedDomains: [], allowlistDomains: [], keywords: [], lockIncognito: false };
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => adult });

    for (const t of [6000, 15_000, 24_000, 34_000]) await watcher.inspectOnce(t);

    expect(openExternal).toHaveBeenCalledTimes(3);
  });
});

describe('WindowsBrowserWatcher com a URL lida por UIA', () => {
  const rules: RuleEngineState = { enabledCategories: [], blockedDomains: ['bet365.com'], allowlistDomains: [], keywords: [], lockIncognito: false };

  it('domínio bloqueado que não aparece no título é pego pela URL', async () => {
    // Arrange
    const { src, navigate } = source({ proc: 'chrome', title: 'Apostas esportivas ao vivo', hwnd: '5', url: 'https://www.bet365.com/#/IP/' });
    const adapter = new WindowsBrowserTabAdapter({ helper: src, openExternal: async () => {} });
    const watcher = new WindowsBrowserWatcher({ adapter, getRules: () => rules });

    // Act
    const res = await watcher.inspectOnce(1000);

    // Assert
    expect(res.blocked).toBe(true);
    expect(res.domain).toBe('bet365.com');
    expect(navigate).toHaveBeenCalledWith('5', expect.stringContaining('domain=bet365.com'));
  });

  it('a página de bloqueio aberta na mesma aba não é avaliada de novo', async () => {
    const { src, navigate } = source({ proc: 'chrome', title: 'Página pausada — monBlock', hwnd: '5', url: BLOCK_URL });
    const watcher = new WindowsBrowserWatcher({ adapter: new WindowsBrowserTabAdapter({ helper: src }), getRules: () => ({ ...rules, keywords: ['monblock', 'bet365'] }) });
    expect((await watcher.inspectOnce(1000)).blocked).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});
