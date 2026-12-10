# Troca de Ajudante — Plano de Implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para implementar este plano tarefa por tarefa. Os passos usam checkbox (`- [ ]`).

**Objetivo:** permitir trocar o Ajudante com a senha dele (na hora) ou sem ele (espera de 72 h com motivo `swap`), separar essa espera da de desinstalar, deixar o Ajudante sair por `/sair` e exigir um ritual de confirmação para iniciar qualquer espera.

**Arquitetura:** `CooldownState` ganha `purpose`, e o daemon decide o que cada espera concluída libera: troca → só `INITIATE_PAIRING*` sem senha; desinstalar → só `UNINSTALL_AUTHORIZED`. Os avisos ao Ajudante passam a citar o motivo. O renderer ganha a seção "Trocar Ajudante" e um `<dialog>` de 3 passos com frase digitada, e a lógica pura da frase fica em `cooldown-ritual.js`, testável por `vm`.

**Stack:** TypeScript (daemon/main/preload), JS puro no renderer, Vitest. Sem dependências novas.

**Spec:** `docs/ai/specs/2026-12-10-troca-de-ajudante-design.md` (APROVADA). Leia junto com este plano.

## Restrições globais

- As regras ficam no daemon. O renderer só reflete o estado (spec A3).
- Valores de `purpose`: `'uninstall' | 'swap' | null`. Um estado sem `purpose` e com `startedAtMs` é lido como `'uninstall'`.
- `TRIGGER_EMERGENCY_COOLDOWN` sem `purpose` = `'uninstall'`, para os testes e clientes atuais não mudarem.
- Frase da troca: `Quero trocar meu Ajudante e entendo que ele será avisado`.
- Frase de desinstalar: `Quero desinstalar o monBlock sem meu Ajudante`.
- Na comparação das frases: maiúsculas e minúsculas tanto faz, espaços nas pontas e repetidos são ignorados, acentos contam.
- `/sair` só vale com `/sair confirmar` em até 10 min (`600_000` ms, relógio `now`), e só a partir do `chatId` pareado.
- O 72 h continua com `evaluateEmergencyCooldown` e `trustedNow`, sem alteração.
- Sem dependência nova. Problem Details no formato de `buildProblem`. Textos em pt-BR com acentos.
- Commits em Conventional Commits pt-BR, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Foco de revisão

1. Espera `swap` concluída e tentativa de afrouxar regra (`MUTATE_RULES` reduzindo, sem senha) → continua 403. Teste na Tarefa 1.
2. `/sair confirmar` de um chat que não é o pareado → ignorado. Teste na Tarefa 3.
3. Estado salvo pela 0.13.0 (`cooldown: { startedAtMs: X }`, sem `purpose`) e 72 h depois `UNINSTALL_AUTHORIZED` → 200, e parear sem senha → 403. Teste na Tarefa 1.
4. Espera `swap` concluída e nova troca completada → a espera zera, e um segundo pareamento sem senha volta a dar 403. Teste na Tarefa 1.
5. Falha no envio da mensagem de despedida → o pareamento novo conclui assim mesmo. Teste na Tarefa 2.

---

### Tarefa 1: Motivo da espera, cancelamento e o que cada espera libera

**Arquivos:**
- Modificar: `src/storage/state-store.ts:36-38` (`CooldownState`) e `:152-154` (estado padrão)
- Modificar: `src/daemon/monblockd.ts`
  - tipo `DaemonCommand` (~:136)
  - `DAEMON_COMMAND_TYPES` (~:224)
  - `case 'TRIGGER_EMERGENCY_COOLDOWN'` (~:1843)
  - `case 'UNINSTALL_AUTHORIZED'` (~:1957)
  - `INITIATE_PAIRING` (~:1221), `INITIATE_PAIRING_LINK` (~:1344) e `PAIR_PARTNER` (~:1538)
  - os resets `cooldown: { startedAtMs: null }` (~:1477 e ~:1583)
- Criar teste: `tests/daemon/helper-swap.test.ts`

**Interfaces:**
- Produz:
  - `type CooldownPurpose = 'uninstall' | 'swap'`, exportado de `state-store.ts`.
  - `CooldownState = { startedAtMs: number | null; purpose?: CooldownPurpose | null }`.
  - Comando `{ type: 'TRIGGER_EMERGENCY_COOLDOWN'; purpose?: CooldownPurpose }`, que responde `{ status: 200, unlocked, remainingHours, startedAtMs, purpose }`.
  - Comando `{ type: 'CANCEL_EMERGENCY_COOLDOWN' }`, que responde `{ status: 200, cancelled: boolean }`.
  - Método privado `cooldownUnlockedFor(state, trustedNow, purpose: CooldownPurpose): boolean`.
  - Função `effectiveCooldownPurpose(c: CooldownState): CooldownPurpose | null`, exportada de `state-store.ts`.
- Tarefas 2 e 4 consomem esses tipos.

- [ ] **Passo 1: testes que falham** em `tests/daemon/helper-swap.test.ts`. Use a fixture de relógio de `tests/daemon/monblockd.test.ts:655-690` (`TrustedClock` com `t.wall`/`t.mono`, `H = 3600_000`). O daemon é pareado com `PAIR_PARTNER` + `telegramChatId: '111'` e uma senha forte de teste. Casos:
  - `swap concluída libera parear sem senha e não libera desinstalar`:
    - trigger `swap`, depois `t.mono += 72*H`;
    - `INITIATE_PAIRING { partnerName: 'Bia', telegramChatId: '222' }` → `status` 200;
    - `UNINSTALL_AUTHORIZED` → 403.
  - `swap com 71h59 ainda exige a senha`: `t.mono += 72*H - 60_000` → `INITIATE_PAIRING` sem senha → 403.
  - `uninstall concluída não libera parear sem senha`: → 403. E `UNINSTALL_AUTHORIZED` → 200.
  - `swap concluída não afrouxa a catraca`: `MUTATE_RULES` com `enabledCategories: []` sem credencial → 403.
  - `PAIR_PARTNER sem senha atual continua 403 mesmo com swap concluída`.
  - `uma espera por vez`: com `uninstall` ativa, trigger `swap` → 409, e vice-versa.
  - `mesmo motivo é idempotente`: trigger `uninstall` duas vezes → mesmo `startedAtMs`.
  - `swap sem Ajudante pareado` → 400 (daemon novo, sem `PAIR_PARTNER`).
  - `motivo inválido é recusado`: `{ type: 'TRIGGER_EMERGENCY_COOLDOWN', purpose: 'x' }` (com cast) → 400. A fronteira IPC não confia no tipo.
  - `cancelar zera a espera`: `CANCEL_EMERGENCY_COOLDOWN` → `{ status: 200, cancelled: true }`. Depois, `GET_STATE` mostra `state.cooldown` com `startedAtMs: null` e `purpose: null`. Cancelar sem espera → `cancelled: false`.
  - `estado da 0.13.0 sem purpose vale como uninstall`:
    - grava via `store` o estado com `cooldown: { startedAtMs: <trustedNow> }`, como o teste de `monblockd.test.ts:1144` faz;
    - `+72h` → desinstalar 200, e parear sem senha 403.
  - `troca concluída zera a espera`: swap `+72h` → `PAIR_PARTNER` com `currentPartnerPassword` correto e `telegramChatId: '222'` (pareamento completo síncrono). Depois `cooldown` fica `{ startedAtMs: null, purpose: null }`, e um novo `INITIATE_PAIRING` sem senha → 403.

- [ ] **Passo 2:** `npx vitest run tests/daemon/helper-swap.test.ts`. Esperado: FALHA (ainda não há `purpose` nem `CANCEL_EMERGENCY_COOLDOWN`).

- [ ] **Passo 3: implementar.**
  - **Gates de pareamento:** em `INITIATE_PAIRING` e `INITIATE_PAIRING_LINK`, a checagem `state.paired && state.partnerCredentials` passa a aceitar `authorized || this.cooldownUnlockedFor(state, trustedNow, 'swap')`. O `PAIR_PARTNER` fica como está.
  - **Desinstalação:** `authorizedByCooldown` passa a usar `cooldownUnlockedFor(state, trustedNow, 'uninstall')`.
  - **`repairingGate`:** fica como está (qualquer motivo, decisão da spec).
  - **`TRIGGER_EMERGENCY_COOLDOWN`:**
    - outra espera ativa (`effectiveCooldownPurpose` diferente do pedido) → `buildProblem(409, 'Já existe uma espera em andamento', 'Cancele a espera atual antes de iniciar outra.', '/ipc/monblockd/trigger-emergency-cooldown')`;
    - `swap` sem `partnerCredentials` → 400 `'Não há Ajudante para trocar'`.
  - `purpose` fora de `'uninstall' | 'swap' | undefined` → 400 `'Motivo de espera inválido'`.
  - **`CANCEL_EMERGENCY_COOLDOWN`:** grava `cooldown: { startedAtMs: null, purpose: null }` e `lastCooldownAlert: undefined`.
  - **Resets:** os dois `cooldown: { startedAtMs: null }` passam a incluir `purpose: null`.
  - Acrescentar `'CANCEL_EMERGENCY_COOLDOWN'` em `DAEMON_COMMAND_TYPES`.

- [ ] **Passo 4:** `npx vitest run tests/daemon` e `npx tsc --noEmit`. Esperado: tudo passa, inclusive os testes antigos de cooldown.

- [ ] **Passo 5: commit** `feat(ajudante): separar espera de troca e de desinstalacao no daemon`.

### Tarefa 2: Avisos com motivo, aviso de cancelamento e despedida do Ajudante antigo

**Arquivos:**
- Modificar: `src/daemon/monblockd.ts`
  - texto do aviso de espera em `tick()` (~:633-642)
  - `CANCEL_EMERGENCY_COOLDOWN` (Tarefa 1)
  - fim do pareamento em `CHECK_PAIRING_STATUS` (~:1473) e em `PAIR_PARTNER` (~:1583)
- Teste: `tests/daemon/helper-swap.test.ts`, com a fixture de avisos de `tests/daemon/monblockd.test.ts:906-962` (`telegramClient` falso cujo `sendAlert` coleta `alerts`)

**Interfaces:**
- Consome `effectiveCooldownPurpose` (Tarefa 1).
- Produz o método privado `notifyFormerPartner(oldChatId: string | undefined, newChatId: string | undefined, botToken?: string): Promise<void>`, em melhor esforço: um `try/catch` que só registra no log.

- [ ] **Passo 1: testes que falham.**
  - `aviso de swap cita a troca`: trigger `swap`, depois `tick()` → um aviso contém `trocar de Ajudante` e `72 h`.
  - `aviso de uninstall mantém o texto atual`: contém `desinstalar`.
  - `cancelar avisa o Ajudante`: depois do cancelamento, um aviso contém `foi cancelada`.
  - `troca avisa o Ajudante antigo`: o `PAIR_PARTNER` com senha atual e `telegramChatId: '222'` gera um `sendAlert` para `'111'` com o texto `Você deixou de ser o Ajudante no monBlock.`
  - `despedida que falha não desfaz a troca`: `sendAlert` lança uma exceção para `'111'` → a resposta é 200 e `GET_STATE` mostra `paired: true`.
  - `re-parear o mesmo chat não manda despedida`.

- [ ] **Passo 2:** rodar o arquivo. Esperado: FALHA.

- [ ] **Passo 3: implementar.**
  - **Aviso da espera `swap`:**
    ```
    ⏳ Foi iniciada a espera de 72 h para trocar de Ajudante (início <iso> UTC). Faltam N h. Ao fim, outra pessoa poderá ser pareada no seu lugar. Se não foi combinado, converse com a pessoa.
    ```
  - **Aviso da espera `uninstall`:** o texto atual.
  - **Cancelamento:** envio direto via `this.telegramFor(chatId, state.telegramBot?.token).sendAlert(...)`, em melhor esforço:
    ```
    ✅ A espera de 72 h para <trocar de Ajudante|desinstalar o monBlock> foi cancelada.
    ```
  - **Despedida:** chamar `notifyFormerPartner` antes de gravar as credenciais novas, quando `old !== new`.

- [ ] **Passo 4:** `npx vitest run tests/daemon`. Esperado: tudo passa.

- [ ] **Passo 5: commit** `feat(ajudante): avisar motivo, cancelamento e despedida pelo Telegram`.

### Tarefa 3: `/sair` em duas etapas

**Arquivos:**
- Modificar: `src/daemon/monblockd.ts`, em `handleTelegramCommand` (~:904): a lista do `/ajuda` e um novo ramo antes de "Comando não reconhecido".
- Teste: `tests/daemon/helper-swap.test.ts`, com o harness de `tests/daemon/pairing-link.test.ts:14-60` (transporte falso com `updates`, pareando pelo link com o chat 42) e `d.tick()` para consumir comandos.

**Interfaces:**
- Produz o campo privado `pendingResignation: { chatId: string; atMs: number } | null`, só em memória.
- O estado depois de `/sair confirmar` fica `paired: false` e `partnerCredentials: undefined`. O tombstone é reescrito como `{ pairedAtMs: trustedNow, telegramChatId: undefined, resigned: true }`, e `repairingGate` retorna `null` quando `tombstone.resigned`.
- Modificar `PairingTombstone` em `src/storage/state-store.ts:85-88` (`resigned?: boolean`).

- [ ] **Passo 1: testes que falham.**
  - `/sair pede confirmação e não muda nada`: depois do `tick`, `paired: true`, e o bot respondeu com uma mensagem que contém `/sair confirmar`.
  - `/sair confirmar em até 10 min remove o Ajudante e mantém as regras`:
    - `paired: false`;
    - `rules` iguais às de antes;
    - `MUTATE_RULES` reduzindo sem credencial → 403;
    - `INITIATE_PAIRING_LINK` novo sem senha → 200 (não dá 423).
  - `/sair confirmar depois de 10 min é ignorado`: com `t.mono` / `now` + 601_000 → `paired: true`.
  - `/sair confirmar de outro chat é ignorado`.
  - `/sair com espera ativa mantém a espera`: `cooldown.startedAtMs` inalterado.

- [ ] **Passo 2:** rodar. Esperado: FALHA.

- [ ] **Passo 3: implementar** o ramo. Respostas do bot:
  - Ao `/sair`:
    ```
    Tem certeza? Você deixará de ser o Ajudante e não receberá mais avisos. As regras da pessoa continuam travadas. Envie /sair confirmar em até 10 minutos.
    ```
  - Ao confirmar:
    ```
    Pronto. Você não é mais o Ajudante.
    ```
  - No `/ajuda`, acrescentar a linha:
    ```
    • /sair — Deixar de ser o Ajudante (pede confirmação)
    ```
  - O app sabe da saída pelo `GET_STATE` (`paired: false`). O aviso no app é da Tarefa 5.

- [ ] **Passo 4:** `npx vitest run tests/daemon`. Esperado: tudo passa.

- [ ] **Passo 5: commit** `feat(ajudante): permitir que o Ajudante saia com /sair`.

### Tarefa 4: Ponte IPC (main + preload)

**Arquivos:**
- Modificar: `src/main/main.ts:740-744` (`monblock:trigger-emergency-cooldown`, que passa a ler `payload.purpose`) e um handler novo `monblock:cancel-emergency-cooldown`.
- Modificar: `src/preload/preload.ts:41` e `:132`, e `src/preload/preload-bridge.cjs:58`.
- Teste: não há testes de handlers IPC em `tests/main/`. A checagem é o `tsc` mais o `satisfies` de `DAEMON_COMMAND_TYPES`, e a validação de `purpose` é coberta na Tarefa 1 (o daemon recusa motivo inválido).

**Interfaces:**
- Produz na ponte:
  - `triggerEmergencyCooldown(payload?: { purpose?: 'uninstall' | 'swap' })`;
  - `cancelEmergencyCooldown(): Promise<unknown>`.
- `initiatePairingLink({ partnerName, currentPartnerPassword? })` já existe e é reaproveitado.
- No main, `purpose` é validado: só `'uninstall'` ou `'swap'`; qualquer outro valor é descartado e vira `undefined`.

- [ ] **Passo 1:** implementar e rodar `npx tsc --noEmit && npm test`. Esperado: passa.
- [ ] **Passo 2: commit** `feat(ajudante): expor espera com motivo e cancelamento na ponte`.

### Tarefa 5: Telas e ritual de confirmação

**Arquivos:**
- Criar: `src/renderer/cooldown-ritual.js`. É um script clássico que define `globalThis.monblockRitual = { PHRASES, normalizePhrase, phraseMatches }`.
- Modificar: `src/renderer/index.html`:
  - carregar `cooldown-ritual.js` antes de `renderer-init.js` (:939);
  - na seção "Ajudante e recuperação" (~:777), o bloco "Trocar Ajudante";
  - o bloco atual da espera vira "Iniciar espera para desinstalar";
  - um `<dialog id="cooldownRitualDialog">` com 3 passos.
- Modificar: `src/renderer/renderer-init.js`, ~:29-31, ~:253-262, ~:297 e ~:849, para ler `cooldown.purpose`, o ritual, o cancelamento, a troca com senha e o aviso de "sem Ajudante".
- Modificar: `src/renderer/renderer.css`, para os estilos do dialog com tokens existentes (sem cor nova).
- Modificar: `scripts/copy-assets.mjs:6-8`, acrescentando `['src/renderer/cooldown-ritual.js', 'dist/renderer/cooldown-ritual.js']`. Sem isso, o app empacotado não carrega o script.
- Criar teste: `tests/ui/cooldown-ritual.test.ts`, que carrega o script via `vm` como `tests/ui/renderer-boot.test.ts`.

**Interfaces:**
- `PHRASES = { swap: 'Quero trocar meu Ajudante e entendo que ele será avisado', uninstall: 'Quero desinstalar o monBlock sem meu Ajudante' }`.
- `normalizePhrase(s: string): string` faz trim, junta espaços repetidos (`/\s+/g` → `' '`) e passa para minúsculas com `toLocaleLowerCase('pt-BR')`.
- `phraseMatches(typed: string, purpose: 'swap' | 'uninstall'): boolean`.
- Consome a ponte da Tarefa 4.

- [ ] **Passo 1: testes que falham** em `tests/ui/cooldown-ritual.test.ts`:
  - `phraseMatches('  quero TROCAR meu   ajudante e entendo que ele será avisado ', 'swap') === true`;
  - `phraseMatches('Quero trocar meu Ajudante e entendo que ele sera avisado', 'swap') === false` (sem acento);
  - `phraseMatches(PHRASES.uninstall, 'swap') === false`;
  - `phraseMatches('', 'uninstall') === false`.
  - Acrescentar em `renderer-boot.test.ts` que o init continua sem lançar com o novo script carregado antes.

- [ ] **Passo 2:** rodar. Esperado: FALHA.

- [ ] **Passo 3: implementar o script e a UI**, conforme a seção 4 da spec. Decisões que já ficam tomadas:
  - **Passos 1 e 2** do dialog: textos da RN-SWAP-07, com os botões "Continuar" e "Cancelar".
  - **Passo 3:**
    - `<input>` com `autocomplete="off"`, `spellcheck="false"`, e handlers de `paste` e `drop` com `preventDefault()`;
    - a frase esperada aparece acima do campo;
    - o botão "Iniciar espera" fica `disabled` até `phraseMatches` dar verdadeiro.
  - `Esc` fecha o dialog sem efeito.
  - **Espera ativa:** mostra o motivo ("troca de Ajudante" / "desinstalação"), o tempo restante e o botão "Cancelar espera", que chama `cancelEmergencyCooldown`. O botão da outra espera fica `disabled`, com o texto "Cancele a espera atual para iniciar outra."
  - **"Trocar agora":** abre o fluxo de pareamento por link (`renderer-init.js` ~:735) com um campo extra, "Senha do Ajudante atual", enviado como `currentPartnerPassword`.
  - **Espera `swap` concluída:** mostra o botão "Parear novo Ajudante", que abre o mesmo fluxo sem a senha.
  - **`paired: false` vindo de `paired: true`** (o `/sair`): mostra no painel o aviso "Seu Ajudante saiu. Suas regras continuam travadas. Pareie um novo Ajudante." usando `notify`.

- [ ] **Passo 4:** `npx vitest run tests/ui` e `npm test`. Esperado: tudo passa.

- [ ] **Passo 5: verificação visual:** abrir o app no preview (`npm run dev` ou o equivalente em `.claude/launch.json`).
  - Percorrer o ritual: colar é bloqueado, o botão só habilita com a frase, `Esc` fecha.
  - Tirar um screenshot.

- [ ] **Passo 6: commit** `feat(ajudante): tela de troca de Ajudante e ritual de confirmacao`.

### Tarefa 6: Documentação

**Arquivos:**
- `docs/domains/partner_accountability/business-rules.md`:
  - na máquina de estados, `ActivePaired → SwapCooldown72h → (pareamento novo) ActivePaired`, `→ Cancelado` e `ActivePaired → Unpaired` (`/sair`);
  - RN-SWAP-01 a 07;
  - na matriz de permissões, "Cancelar espera = só o Usuário".
- `docs/domains/partner_accountability/tech-design.md`: o `TRIGGER_EMERGENCY_COOLDOWN { purpose }` e o `CANCEL_EMERGENCY_COOLDOWN`.
- `README.md`, na seção do Ajudante: trocar com a senha, trocar sem ele e `/sair`.
- `CHANGELOG.md`, em `[Unreleased]` → "Adicionado".
- `src/renderer/index.html`, no resumo legal (~:925): "Espera de 72 horas: desinstalar ou trocar de Ajudante sem ele exige 72 horas, e ele é avisado."

- [ ] **Passo 1:** editar. Depois `npm test` (o teste do resumo legal, se houver, continua verde).
- [ ] **Passo 2: commit** `docs(ajudante): documentar troca de Ajudante e /sair`.

---

## Alternativas consideradas

- **Abordagem B** (duas esperas independentes) e **C** (separar só na UI): descartadas na spec, seção 6.
- **Ritual como componente separado (ES module):** descartado. O renderer carrega scripts clássicos sem bundler, e um `<script>` a mais com um objeto global segue o padrão atual, com o menor diff.
- **`/sair` imediato, sem confirmação:** descartado. Um toque acidental removeria o Ajudante.

## Reversão (rollback)

- Cada tarefa é um commit isolado e pode ser revertida com `git revert` em ordem inversa (6 → 1). A Tarefa 1 é a base das demais.
- **Estado:** `purpose` e `resigned` são campos aditivos e não exigem migração. Reverter o código faz a versão anterior ignorar esses campos.
- Risco conhecido: uma espera `swap` em curso passa a valer como desinstalação na versão antiga. Esse risco está aceito na spec, seção 8.
- **Antes de publicar:** release estável só depois da verificação final. Se algo quebrar em produção, publicar a correção como nova versão. O updater não rebaixa versão.

## Verificação final

- `npm test` e `npx tsc --noEmit` verdes, e lint, se o projeto tiver.
- `graphify update .` depois das mudanças de código (regra do repo).
- Revisão do branch inteiro antes do PR.
