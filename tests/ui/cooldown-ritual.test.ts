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
