/** Ritual de início das esperas de 72 h (spec troca de Ajudante, RN-SWAP-07). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type Ritual = {
  PHRASES: { swap: string; uninstall: string };
  normalizePhrase: (s: string) => string;
  phraseMatches: (typed: string, purpose: 'swap' | 'uninstall') => boolean;
};

function loadRitual(): Ritual {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/renderer/cooldown-ritual.js'), 'utf8');
  const ctx: Record<string, unknown> = {};
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);
  return ctx.monblockRitual as Ritual;
}

describe('cooldown-ritual.js', () => {
  const ritual = loadRitual();

  it('fixa as frases exatas da spec', () => {
    expect(ritual.PHRASES).toEqual({
      swap: 'Quero trocar meu Ajudante e entendo que ele será avisado',
      uninstall: 'Quero desinstalar o monBlock sem meu Ajudante',
    });
  });

  it('aceita maiúsculas e espaços diferentes', () => {
    expect(ritual.phraseMatches('  quero TROCAR meu   ajudante e entendo que ele será avisado ', 'swap')).toBe(true);
  });

  it('acentos contam', () => {
    expect(ritual.phraseMatches('Quero trocar meu Ajudante e entendo que ele sera avisado', 'swap')).toBe(false);
  });

  it('a frase de um motivo não vale para o outro', () => {
    expect(ritual.phraseMatches(ritual.PHRASES.uninstall, 'swap')).toBe(false);
    expect(ritual.phraseMatches(ritual.PHRASES.swap, 'uninstall')).toBe(false);
  });

  it('vazio ou motivo desconhecido não passa', () => {
    expect(ritual.phraseMatches('', 'uninstall')).toBe(false);
    expect(ritual.phraseMatches(ritual.PHRASES.swap, 'x' as 'swap')).toBe(false);
  });
});

describe('ritual no renderer (DOM falso mínimo)', () => {
  type Fake = Record<string, any>;
  const stub = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, p) => (p === Symbol.toPrimitive ? () => '' : p === 'length' ? 0 : p === Symbol.iterator ? undefined : stub()),
      apply: () => stub(),
    });

  function boot() {
    const elements = new Map<string, Fake>();
    const make = (id: string): Fake => {
      const listeners: Record<string, Array<(e: unknown) => unknown>> = {};
      const base: Fake = {
        id, hidden: false, disabled: false, value: '', textContent: '', open: false, dataset: {}, style: {}, listeners,
        addEventListener: (t: string, f: (e: unknown) => unknown) => (listeners[t] ??= []).push(f),
        fire: (t: string, e: Fake = {}) => {
          const ev = { preventDefault: () => { ev.defaultPrevented = true; }, defaultPrevented: false, currentTarget: proxy, ...e };
          for (const f of listeners[t] ?? []) f(ev);
          return ev;
        },
        showModal: () => { base.open = true; },
        close: () => { base.open = false; },
        focus: () => undefined,
      };
      const proxy: Fake = new Proxy(base, { get: (t, p) => (p in t ? t[p as string] : stub()), set: (t, p, v) => ((t[p as string] = v), true) });
      return proxy;
    };
    const byId = (id: string) => elements.get(id) ?? (elements.set(id, make(id)), elements.get(id)!);
    const ctx: Record<string, unknown> = {
      document: new Proxy({ getElementById: byId, querySelectorAll: () => [], documentElement: make('html') }, { get: (t, p) => (p in t ? (t as Fake)[p as string] : stub()) }),
      window: { monblock: stub(), matchMedia: () => stub(), addEventListener() {} },
      localStorage: { getItem: () => null, setItem() {} },
      setTimeout, clearTimeout, setInterval: () => 0, clearInterval, console,
    };
    ctx.globalThis = ctx;
    const dir = path.resolve(import.meta.dirname, '../../src/renderer');
    vm.runInNewContext(fs.readFileSync(path.join(dir, 'cooldown-ritual.js'), 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(dir, 'renderer-init.js'), 'utf8'), ctx);
    return byId;
  }

  it('colar é bloqueado, o botão só habilita com a frase e Esc fecha sem efeito', () => {
    // Arrange: abre o ritual de desinstalar e avança até a frase
    const $ = boot();
    $('startCooldownBtn').fire('click');
    $('ritualNextBtn').fire('click');
    $('ritualNextBtn').fire('click');

    // Act + Assert
    expect($('cooldownRitualDialog').open).toBe(true);
    expect($('ritualProgress').textContent).toBe('Passo 3 de 3');
    expect($('ritualPhraseInput').fire('paste').defaultPrevented).toBe(true);
    expect($('ritualPhraseInput').fire('drop').defaultPrevented).toBe(true);
    expect($('ritualNextBtn').disabled).toBe(true);

    $('ritualPhraseInput').value = 'quero desinstalar o monBlock sem meu ajudante';
    $('ritualPhraseInput').fire('input');
    expect($('ritualNextBtn').disabled).toBe(false);

    $('cooldownRitualDialog').fire('cancel');
    expect($('cooldownRitualDialog').open).toBe(false);
    expect($('ritualPhraseInput').value).toBe('');
  });
});

describe('espera ativa no index.html', () => {
  const html = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/renderer/index.html'), 'utf8');
  it('o cronômetro não fica numa região que o leitor de tela anuncia a cada segundo', () => {
    const card = /<div[^>]*id="activeCooldownCard"[^>]*>/.exec(html)?.[0] ?? '';
    expect(card).not.toMatch(/aria-live|role="status"/);
    expect(html).toMatch(/id="cooldownTimerDisplay"[^>]*role="timer"|role="timer"[^>]*id="cooldownTimerDisplay"/);
    expect(html).toMatch(/id="cooldownPurposeDisplay"/);
  });
});
