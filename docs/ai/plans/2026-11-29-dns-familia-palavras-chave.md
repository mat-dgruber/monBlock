# Plano v2: DNS família nos navegadores + palavras-chave + cooldown (bypass porndos.com)

- **Data:** 2026-11-29
- **Status:** APROVADO v2 em 2026-11-29 (revisado por /plan-criticize e goldfish-critic)
- **Branch:** `feat/dns-familia`, criada de `dev` depois do merge do PR #24. PR para `dev`; depois `dev` → `main` (fluxo atual do repositório).

## Mudanças em relação à v1 (goldfish-critic: NÃO APTO)

- **Fase D (mesma aba) e detecção por evento saíram deste plano.** Vão para um plano próprio (`2026-11-29-camada3-mesma-aba-eventos.md`), que começa por spikes.
  - **Motivos:**
    - `SetWinEventHook` exige uma thread com laço de mensagens, o que o helper não tem.
    - Eventos não solicitados quebram o protocolo request/response do helper.
    - A injeção de teclas tem TOCTOU, UIPI e o problema do `Ctrl+L` no Dia.
    - A UIA liga o modo de acessibilidade do Chromium, com custo no navegador.
  - Com a fase B ativa, o conteúdo já não carrega, então a aba que sobra é o problema menor.
- **`fuck`/`fucks`/`fucking` saíram:** é palavrão, não pornografia (falso positivo em YouTube, música, notícias).
- **Bugs reais corrigidos antes das palavras:**
  - o título cru anulava `sanitizeBenignTitleContexts`;
  - palavra cortada por `…` casava como palavra inteira.
- **Contrato do registro:** valor ausente agora é exigido e acusado pelo drift. Na v1, o rollback não apagava `DnsOverHttpsTemplates`.
- **S1 ampliado,** com go/no-go fixo, Firefox/Edge/Brave e split-DNS.
- **Blast radius:** Linux e o desinstalador do macOS.
- **Limite de redirecionamentos,** contra uma enxurrada de abas.

## 1. Problema (teste real, 2026-11-28)

No Dia, um vídeo em `porndos.com` abriu.

| Camada | Por que não pegou |
|---|---|
| 1. hosts | `porndos.com` fora de `adult.domains.txt` (6.454 domínios). |
| 2. Política | Mesma lista. |
| 3. Vigia | No Windows só há o título, sem domínio e cortado em ~35 caracteres no Dia. Nenhuma palavra-chave casa. |

**Evidência:** a Cloudflare for Families (`1.1.1.3`) responde `0.0.0.0` para `porndos.com` e `pornhub.com`, e o IP real para `example.org`.

## 2. Critérios de aceite (BDD)

- **Dado** Adulto ativo e o S1 aprovado, **quando** abro `porndos.com` no Dia, Chrome, Edge, Brave ou Firefox, **então** não carrega (erro de DNS ou página bloqueada).
- **Dado** o DoH família, **quando** abro `pornhub.com` ou um domínio que só está no hosts do monBlock, **então** continua bloqueado. O `URLBlocklist` cobre, mesmo que o hosts deixe de valer no navegador.
- **Dado** o corpus de títulos:
  - **0 falso positivo** nos ~40 títulos comuns (notícias, saúde, Wikipedia, YouTube com palavrão, "Pussy Riot", "food porn" quando não for adulto);
  - **≥ 90% de acerto** nos ~40 títulos explícitos, incluindo títulos cortados com `…`.
- **Dado** um título cortado "Pornography add…", **então** `porn` não casa com o fragmento cortado no fim.
- **Dado** a página de bloqueio fechada com a aba original em primeiro plano, **então** a vigia redireciona de novo em ≤ 4,5 s (cooldown de 3 s + uma consulta de 1,5 s).
- **Dado** um título bloqueado que se mantém e o navegador padrão diferente do que está em primeiro plano, **então** no máximo 3 redirecionamentos por minuto por regra. Sem enxurrada de abas.
- **Dado** Adulto desligado pelo Ajudante, **então** no próximo ciclo:
  - `DnsOverHttpsMode=off`;
  - `DnsOverHttpsTemplates` **removido** (o drift acusa se sobrar).

## 3. Spike S1: DoH família por política (go/no-go antes da fase B)

Valores temporários:

- `DnsOverHttpsMode=secure`;
- `DnsOverHttpsTemplates=https://family.cloudflare-dns.com/dns-query`;
- no Firefox: `DNSOverHTTPS {Enabled, ProviderURL, Locked, Fallback:false}`.

O teste roda nesta máquina, que está **fora de domínio AD**.

| # | Teste | Navegadores |
|---|---|---|
| 1 | `porndos.com` não carrega | Dia, Chrome, Edge, Brave, Firefox |
| 2 | domínio só no hosts (`e2e-probe.example` via MUTATE) | os 5 |
| 3 | `example.org`, `google.com`, `github.com` carregam e o tempo de carga não piora de forma perceptível | os 5 |
| 4 | Rede sem acesso à Cloudflare (bloqueio de `1.1.1.3`/`1.0.0.1` no firewall local, temporário) | Dia, Chrome |
| 5 | Nome local/split-DNS (`localhost`, nome do roteador/NAS se houver, nome NetBIOS) | Dia, Chrome |
| 6 | `edge://policy`, `chrome://policy` e `about:policies` mostram a política aplicada, sem "Erro" | os 5 |

**Go/no-go:**

- **GO `secure`:**
  - o teste 1 passa em ≥ 4 de 5 navegadores, e o Dia é obrigatório;
  - o teste 3 passa em todos;
  - os testes 4 e 5 só degradam o próprio item: sem DNS para a Cloudflare, ou nome local quebrado com contorno documentado.
- **GO `automatic`:** os testes 1 e 3 passam, mas o teste 4 ou o 5 inviabiliza o uso diário com `secure`. Nesse caso, registrar no ADR que bloquear `1.1.1.3` no firewall vira bypass, e que isso exige admin.
- **NO-GO:** o teste 1 falha no Dia, ou o teste 3 falha em qualquer navegador. A fase B para, e volto com o relatório.
- Um navegador que não aceitar a política (ex.: Edge sem gerenciamento) fica listado como limitação e não bloqueia o GO.

**Resultado (2026-11-29): GO `secure`.** Bloqueia `porndos.com` no Chrome, no Edge e no Dia, mantém o hosts e os nomes locais. O `automatic` deixou o site carregar. Brave e Firefox não estão instalados nesta máquina e ficaram sem validação.

**Saída:** `docs/ai/reports/2026-11-29-spike-dns-familia.md`. Toda política temporária é removida no fim do spike, e a remoção é conferida com `reg query`.

## 4. Fases

### A. Correções no caminho do título + palavras-chave

1. **Bug do haystack.**
   - Em `evaluateUrlAndTitle`, quando a entrada não é URL e `url === title` (caminho de `inspectByTitle`), o haystack usa só o título sanitizado: sem `rawTerm` cru duplicado, que anula `sanitizeBenignTitleContexts`.
   - Teste: título com contexto benigno não bloqueia.
2. **Palavra cortada.**
   - Se o título termina em `…` (ou `...`), a última palavra antes dele é descartada antes da avaliação.
   - Teste: "Pornography add…" não casa `porn`; "Free Porn Videos…" casa.
3. **Lista** (`src/domain/lists/adult.keywords.txt`).
   - **Entram:** `porn`, `porns`, `pornstar`, `pornstars`, `blowjob`, `blowjobs`, `cumshot`, `creampie`, `milf`, `milfs`, e combinadas `free,porn`, `porn,videos`, `sex,videos`.
   - **Não entram:** `fuck*`, `pussy`, `anal sex` (falso positivo), nem as duplicatas `xvideos`/`xnxx`/`hentai` (já existem).
   - Falsos positivos de `porn` (`food porn`, `porn addiction`): tratar por `sanitizeBenignTitleContexts`. Se um termo não fechar 0 FP no corpus, ele sai.
4. **Teste de corpus** `tests/adult-title-corpus.test.ts`.
   - ~40 explícitos (inclui os títulos reais deste caso, cortados);
   - ~40 comuns;
   - critérios da seção 2.
5. `npm run gen-lists`; o `--check` do CI cobre a lista gerada.

### B. DNS família nas políticas (só com GO do S1)

1. **Contrato.**
   - `buildBrowserPolicies(params)` ganha `familyDns: boolean`, true quando `enabledCategories` inclui `adult`.
   - Chromium: `DnsOverHttpsMode` (o valor do S1) e, se `familyDns`, `DnsOverHttpsTemplates`.
   - Firefox: `DNSOverHTTPS` com `Enabled`, `ProviderURL`, `Locked` e `Fallback` conforme o S1.
   - O endpoint é constante no código.
2. **Registro (Windows).**
   - `ManagedRegistryKey` ganha `absent?: string[]`.
   - Com `familyDns=false`, a chave raiz leva `absent: ['DnsOverHttpsTemplates']`. O manifesto `.reg` emite `"DnsOverHttpsTemplates"=-`.
   - O drift (`reg query`) acusa um valor ausente que esteja presente.
   - Testes: manifesto, parser e drift nos dois sentidos.
3. **Chamadores de `buildBrowserPolicies`.**
   - `platform-enforcer.ts` (macOS, plist) e `linux-platform-enforcer.ts` (JSON): parâmetro novo, com teste unitário cada.
   - A validação real fica só no Windows nesta entrega; macOS e Linux são marcados como "não validado em máquina" no relatório.
4. **Limpeza.**
   - `packaging/windows/uninstall.ps1`, `scripts/windows/uninstall-dev.ps1` e `restoreSystemCleanState`: apagar `DnsOverHttpsTemplates`.
   - `packaging/macos/uninstall.sh`: a chave equivalente no plist.
   - O E2E Windows (`limpo.registro`) já cobre a limpeza.
5. **Semântica entre camadas** (no ADR).
   - **Allowlist / grant de domínio:** não furam o DNS família. Um domínio liberado que a Cloudflare bloqueie continua sem resolver.
     - É aceito porque a Cloudflare Family só bloqueia adulto e malware, e a liberação existe para estudo/trabalho.
     - A página de liberação avisa quando o pedido é de um domínio que a Cloudflare bloqueia (fora desta entrega: só registrar no ADR).
   - **Grant `*` (pausa total do Ajudante):** também não desliga o DNS família. A pausa vale para a lista do monBlock, não para o filtro de adulto.
     - Para desligar o filtro, o Ajudante desliga a categoria Adulto. É o caminho de contingência se a Cloudflare cair.
   - **Extensões de VPN/proxy:** anulam o DoH; é um risco conhecido e listado. As políticas de extensões ficam fora do escopo.
6. **ADR** `docs/adrs/NNNN-dns-familia-cloudflare.md` com:
   - a dependência externa;
   - a privacidade (as consultas DNS dos navegadores vão para a Cloudflare);
   - o modo escolhido pelo S1;
   - a semântica acima;
   - o caminho de contingência.
7. **Texto na UI:** na descrição da categoria Adulto, uma linha sobre o filtro DNS da Cloudflare.

### C. Cooldown + limite de redirecionamentos

- `redirectCooldownMs` de 10 s → 3 s.
- Novo limite: no máximo 3 redirecionamentos por minuto por chave de regra (janela deslizante). Passou disso, segura até a janela abrir.
- Testes em `windows-watcher-title.test.ts`:
  - redireciona de novo após 3 s;
  - não redireciona antes;
  - o 4º redirecionamento no mesmo minuto é segurado.

## 5. Restrições

- Sem dependência nova de runtime.
- Usuário comum não desfaz nada: políticas em HKLM e drift a cada ciclo.
- Zero PII em log: a auditoria `layer3.block` continua só com navegador e regra/domínio.
- O helper e o protocolo do helper não mudam neste plano.

## 5a. Alternativas

| | A. Este plano | B. Lean | C. Robusta |
|---|---|---|---|
| O quê | Fase A + DoH família por política + cooldown/limite | Só a fase A + C | DNS do sistema `1.1.1.3` travado pelo daemon + filtro WFP/proxy |
| Sites fora da lista | Sim, nos navegadores com política | Não, só pelo título | Sim, em todos os apps |
| Risco | Cloudflare fora = sem DNS no navegador (contingência: desligar Adulto) | porndos.com continua passando | Quebra VPN/rede corporativa; produto à parte |
| Esforço | Médio | Pequeno | Grande |

Escolha: **A**. A B sai primeiro dentro dela (fases A e C). A C fica registrada no ADR como evolução.

## 6. Casos de borda

- **Navegador aberto quando `DnsOverHttpsTemplates` nasce:** o Dia só aplica depois de reiniciar. O relatório do S1 mede Chrome/Edge/Brave.
  - Nesta entrega não há notificação nova. Se o S1 mostrar que é preciso reiniciar, a notificação entra num item separado do changelog, usando o `notifications.ts` existente.
- **Categoria Adulto ligada/desligada em sequência:** a política é recalculada por estado e é idempotente. O valor `absent` garante a limpeza.
- **Site acessado por IP:** o DoH não ajuda e a Camada 3 só tem o título. Risco aceito.
- **Rede corporativa / split-DNS:** decidido pelo S1 (`secure` vs `automatic`).
- **Título cortado:** regra 2 da fase A.

## 7. Ordem e entregas

1. Spike S1 + relatório (não muda código do produto).
2. Fase A: um commit, com testes e corpus.
3. Fase B + ADR: um commit, com testes e o E2E Windows verde. Só com GO.
4. Fase C: um commit, com testes.
5. CHANGELOG `[Unreleased]`. Reinstalar aqui e repetir o caso real no Dia: porndos.com, título explícito, fechar a página de bloqueio 3×.
6. PR `feat/dns-familia` → `dev`, CI verde, merge (autorizado quando o CI passar); depois `dev` → `main`.

## 8. Rollback

- Cada fase é um commit revertível.
- **Contingência sem release:** o Ajudante desliga a categoria Adulto. No próximo ciclo, o daemon grava `DnsOverHttpsMode=off` e remove `DnsOverHttpsTemplates` (`absent`).
- **Contingência com release:** uma versão com `familyDns` sempre false.

## 9. Fora do escopo

- Página de bloqueio na mesma aba, leitura da URL por UIA e detecção por evento (`SetWinEventHook`): vão para o plano `2026-11-29-camada3-mesma-aba-eventos.md`, com spikes próprios. É o pedido do usuário, adiado, não descartado.
- DNS do sistema (`1.1.1.3` no adaptador) e filtro WFP/proxy local.
- Políticas de extensões (VPN/proxy no navegador).
