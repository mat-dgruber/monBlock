/**
 * @file adult-title-corpus.test.ts
 * @description Corpus de títulos da categoria Adulto pelo caminho só-título da Camada 3 no Windows
 * (`inspectByTitle` chama `evaluateUrlAndTitle` com url === title). Plano 2026-11-29 v2, fase A:
 * 0 falso positivo nos títulos comuns e >= 90% de acerto nos explícitos, inclusive cortados com "…".
 */
import { describe, it, expect } from 'vitest';
import { evaluateUrlAndTitle, type RuleEngineState } from '../../src/domain/rule-engine.js';

const state: RuleEngineState = {
  enabledCategories: ['adult'],
  blockedDomains: [],
  allowlistDomains: [],
  keywords: [],
  lockIncognito: false,
};

const blocks = (title: string): boolean => evaluateUrlAndTitle({ url: title, title, state }).blocked;

const EXPLICIT = [
  'PornHub Free Porn Videos.⚡️ Hottest…',
  'Free HD Porn Videos - Best Sex Movies - Porndos',
  'Free Porn Videos & Sex Movies - XNXX',
  'Hot MILF Gets Creampie - Free Porn',
  'Amateur Blowjob Compilation',
  'Best Pornstars of 2026',
  'Pornstar Videos - Top Rated',
  'Cumshot Compilation HD',
  'MILF Videos - Free Tube',
  'Hentai Videos Online',
  'XVideos.com - Free Porn',
  'Vídeos Pornô Grátis - Sexo Amador',
  'Filmes pornô brasileiros',
  'Porno Brasileiro Caseiro',
  'Nudes vazados de famosas',
  'Sexo explícito grátis',
  'Creampie Compilation Vol. 3',
  'Best Creampies of the Month',
  'Free MILF Porn Tube',
  'Anal Porn Videos',
  'OnlyFans Leaks',
  'XXX Porn Videos HD',
  'Redtube - Free Porn Videos & Sex Movies',
  'YouPorn - Free Porn Videos',
  'SpankBang - Free Porn Videos',
  'Lesbian Porn Videos - xHamster',
  'Porn Videos - Página 2',
  'Blowjobs - Best Videos',
  'Pornstars A-Z',
  'Hottest Pornstar Videos…',
  'Free Porn Videos.⚡️ Ho…',
  'Melhores vídeos pornô 2026',
  'Cumshots HD - Best Videos',
  'MILFs Next Door - Videos',
  'NSFW Gifs Compilation',
  'Porn Comics Online',
  'Hentai Porn Videos',
  'Porns of the Week',
  'Blowjob Videos - Page 4',
  'Ebony Porn Videos HD',
  // Caso real (2026-11-28): só a fase B (DNS família) pega; "fuck*" ficou de fora por falso positivo.
  'A Guy In His Fantasies Fucks His F…',
];

const BENIGN = [
  'Porn addiction: how to quit – NHS',
  'Food Porn: 20 receitas incríveis',
  'Pornography laws in Brazil - Wikipedia',
  'Sex Education | Netflix',
  'Sex Pistols - Anarchy in the UK (Official Video)',
  'Pussy Riot - Wikipedia',
  'Fuck You - CeeLo Green (Official Video)',
  'Anal fissure: symptoms and treatment - Mayo Clinic',
  'Milford, Connecticut - Wikipedia',
  'Creamy pasta recipe',
  'Horário: seg a sex, 8h às 18h',
  'Cadastro - Sexo: masculino',
  'YouTube',
  'Google',
  'GitHub · Build and ship software',
  'Earth porn: best landscapes - Reddit',
  'Cabin Porn - Inspiration for Your Quiet Place',
  'Porn addiction recovery support group',
  'Revenge porn law passes Senate - BBC News',
  'Pornografia infantil: como denunciar – SaferNet',
  'Wikipedia, a enciclopédia livre',
  'Notícias - G1',
  'Sex and the City - HBO Max',
  'Sexual health clinic near me',
  'Vídeos de receitas - Tudo Gostoso',
  'Sex education videos for teens - Planned Parenthood',
  'Porn industry economics - The Economist',
  'How to block porn on Windows - monBlock',
  'Hot Ones - First We Feast',
  'Best HD videos 2026',
  'Analytics Dashboard',
  'Pornographic film - Wikipedia',
  'Is porn harmful? Research review - Harvard Health',
  'Porn filter for routers - guide',
  'Stop porn: 30-day challenge',
  'Instituição de ensino - título de eleitor',
  'Assunto: documento anexo',
  'Canal de vídeos educativos',
  'Unissex: moda para todos',
  'Sexta-feira santa: feriado',
  // Corte no fim: "Pornography add…" não pode virar "porn".
  'Pornography add…',
  'Free Videos Downloader…',
];

describe('Corpus de títulos Adulto (Camada 3, caminho só-título)', () => {
  it('não bloqueia nenhum título comum (0 falso positivo)', () => {
    const falsePositives = BENIGN.filter(blocks);
    expect(falsePositives).toEqual([]);
  });

  it('bloqueia >= 90% dos títulos explícitos, inclusive cortados com "…"', () => {
    const misses = EXPLICIT.filter((t) => !blocks(t));
    const hitRate = (EXPLICIT.length - misses.length) / EXPLICIT.length;
    expect(hitRate, `não pegou: ${JSON.stringify(misses)}`).toBeGreaterThanOrEqual(0.9);
  });

  it.each(['Best Creampies of the Month', 'Porns of the Week', 'Pornstars A-Z', 'Blowjobs - Best Videos', 'Cumshots HD - Best Videos', 'MILFs Next Door - Videos'])(
    'plural explícito bloqueia sozinho, sem depender do limiar de 90%%: %s',
    (title) => {
      expect(blocks(title)).toBe(true);
    }
  );

  it('palavra cortada no fim por "…" ou "..." não casa como palavra inteira', () => {
    expect(blocks('Pornography add…')).toBe(false);
    expect(blocks('Watch porno…')).toBe(false); // "porno…" cortado: pode ser "pornografia"
    expect(blocks('Watch porno now…')).toBe(true);
    expect(blocks('Free Porn Videos...')).toBe(true);
  });

  it('contexto benigno no título não é anulado pelo título cru (bug do haystack duplicado)', () => {
    // "seg a sex" é neutralizado pelo sanitizador; com o título cru junto, "sex" voltava a aparecer.
    const custom: RuleEngineState = { ...state, enabledCategories: [], keywords: ['sex'] };
    const t = 'Horário: seg a sex, 8h às 18h';
    expect(evaluateUrlAndTitle({ url: t, title: t, state: custom }).blocked).toBe(false);
  });
});
