# Checkpoint: DNS família + palavras-chave (pausa em 2026-11-29 ~00:40)

> **CONCLUÍDO em 2026-11-29.**
> - PR #26 (`feat/dns-familia` → `dev`) e #27 (→ `main`) entraram, com fases A, B e C e a correção do limite por navegador padrão.
> - Versão 0.11.0: #28 e #29.
> - Pré-release `v0.11.0` publicada com o Setup `.exe` + `.sha256`.
> - Teste real nos 5 navegadores: Dia, Chrome, Edge, Brave e Firefox.
> - Próximo: plano `2026-11-29-camada3-mesma-aba-eventos.md`.
>
> O conteúdo abaixo é o histórico da pausa.

- **Branch:** `feat/dns-familia` (worktree `.claude/worktrees/windows-impl`), criada de `dev` em `9ca095e`, depois do merge do PR #24.
- **Plano:** `docs/ai/plans/2026-11-29-dns-familia-palavras-chave.md`, **v2 APROVADO** pelo usuário em 2026-11-29.
- **Spike S1:** `docs/ai/reports/2026-11-29-spike-dns-familia.md`. GO `DnsOverHttpsMode=secure`. O `automatic` deixa o site carregar.

## Estado da máquina

- O monBlock 0.10.0 está instalado e **ligado**:
  - serviço `Running`/`Automatic`, com as ações de falha `restart/5000` ×3;
  - tarefa `monBlock\App` ativa;
  - hosts e políticas aplicados;
  - `pornhub.com` → `0.0.0.0`.
- As políticas temporárias do S1 foram removidas; 0 regras de firewall `monblock-s1-*`.

## Repositório

- PR #24 (`feat/windows-f4` → `dev`): **merged** (`9ca095e`).
- PR #25 (`dev` → `main`): **merged** pelo auto-merge depois do CI verde. `main` e `dev` estão em dia.
- Commits nesta branch:
  - `2e4cf26` plano v2 + relatório S1;
  - commit WIP com o teste de corpus em vermelho.

## Onde parou: Fase A (TDD, passo Red feito)

`tests/domain/adult-title-corpus.test.ts` está escrito e **falha de propósito** (3 de 4). O que falta, na ordem:

1. **Haystack** (`src/domain/rule-engine.ts`, ramo não-URL de `evaluateUrlAndTitle`, ~linha 251):
   - quando `url` e `title` são o mesmo texto (caminho `inspectByTitle`), o haystack usa só `sanitizedTitle`;
   - hoje entra `rawTerm` cru, que anula `sanitizeBenignTitleContexts`.
2. **Palavra cortada:**
   - criar um helper que tira a última palavra quando o título termina em `…` ou `...`;
   - aplicar no título antes da avaliação, nos dois ramos (~linhas 230 e 322).
3. **Contextos benignos de "porn"** em `sanitizeBenignTitleContexts`:
   - antes: `food|earth|cabin|room|house|travel|gear|car|design|ruin|map|space|revenge|block|blocking|quit|quitting|stop|anti` + `porn`;
   - depois: `porn` + `addiction|addict|recovery|industry|ban|law|laws|filter|blocker|blockers|harmful`;
   - e `is porn`.
4. **Lista** `src/domain/lists/adult.keywords.txt`:
   - acrescentar `porn`, `porns`, `pornstar`, `pornstars`, `blowjob`, `blowjobs`, `cumshot`, `cumshots`, `creampie`, `milf`, `milfs`;
   - **não** colocar `fuck*`, `pussy`, `anal sex`, `sex,videos` (falso positivo no corpus);
   - rodar `node scripts/gen-lists.mjs`; o CI roda com `--check`.
5. A meta do corpus: 0 FP e ≥ 90% nos explícitos. O título real do caso ("…Fucks His F…") é um erro esperado e documentado: só a fase B pega.
6. `npm test` completo, typecheck, commit da fase A (apagar o WIP com um commit normal por cima, sem reescrever a história publicada).

## Depois

- **Fase B:**
  - `familyDns` em `buildBrowserPolicies` (Windows, macOS, Linux);
  - `ManagedRegistryKey.absent` + `.reg` `"DnsOverHttpsTemplates"=-` + drift;
  - limpeza nos desinstaladores (incluindo `packaging/macos/uninstall.sh`);
  - ADR, texto na UI.
- **Fase C:** cooldown de 3 s + limite de 3 redirecionamentos por minuto por regra.
- Reinstalar, repetir no Dia (porndos.com, título explícito, fechar a página de bloqueio 3×), CHANGELOG, PR `feat/dns-familia` → `dev`.

## Pendências fora deste plano

- O plano próprio da mesma aba + detecção por evento (`2026-11-29-camada3-mesma-aba-eventos.md`), ainda não escrito.
- Release 0.10.0 no GitHub (Setup `.exe` + `.sha256`).
- Pareamento do Ajudante e teste da desinstalação autorizada, com o usuário.
