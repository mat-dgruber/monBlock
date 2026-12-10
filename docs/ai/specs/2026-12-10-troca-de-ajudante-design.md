# Spec: troca de Ajudante e espera de 72 h com motivo

- **Data:** 2026-12-10
- **Status:** APROVADA pelo usuário em 2026-12-10. Artefato em `docs/ai/specs/` (padrão do repo); revisão de construtor e `/plan-criticize` feitas
- **Domínio:** `partner_accountability` (e `daemon_persistence`, `desktop_ui_ccat`)
- **Abordagem escolhida:** A, uma espera só com motivo anotado

## 1. Intenção

Hoje não há como trocar o Ajudante pelo app. O serviço já aceita trocar com a senha do Ajudante atual (`INITIATE_PAIRING*` com `currentPartnerPassword`), mas nenhuma tela expõe isso. A espera de 72 h existe, mas só libera a desinstalação. Além disso, ela começa com um clique, sem confirmação, e não pode ser cancelada.

O usuário precisa trocar de Ajudante em dois casos:

1. **O Ajudante coopera:** a troca é feita na hora, com a senha dele.
2. **O Ajudante sumiu, não coopera ou a relação acabou:** a troca é feita depois de uma espera de 72 h que só o usuário inicia e só o usuário cancela.

O que dá sentido ao produto é que a troca não pode virar uma porta para afrouxar o bloqueio. Começar uma espera tem que ser difícil por querer, e ninguém faz isso por impulso.

## 2. Objetivos, não-objetivos e anti-objetivos

**Objetivos**

- G1: trocar o Ajudante pelo app, na hora, com a senha do Ajudante atual.
- G2: trocar o Ajudante sem ele, por meio de uma espera de 72 h com o motivo `swap`.
- G3: manter a espera de desinstalar (`uninstall`) como fluxo separado, também de 72 h.
- G4: ritual de início igual para as duas esperas: 3 janelas explicativas e a digitação de uma frase exata.
- G5: só o usuário cancela uma espera, e o Ajudante é avisado do início e do cancelamento.
- G6: o Ajudante pode sair por conta própria com `/sair` no Telegram, com efeito imediato.

**Não-objetivos**

- Mais de um Ajudante ao mesmo tempo.
- Esperas simultâneas.
- Trocar o bot do Telegram. Esse fluxo já existe (`SET_BOT_TOKEN`) e não muda.

**Anti-objetivos (falha mesmo que "funcione")**

- A1: ao fim de uma espera de troca, liberar desinstalação ou afrouxar regras.
- A2: o Ajudante conseguir travar a troca para sempre, ou seja, ter poder de veto.
- A3: a separação existir só no app. A regra fica no serviço: um cliente que fala direto com o IPC não pode burlá-la.
- A4: iniciar uma espera com um clique, ou colando a frase.

## 3. Regras de negócio (novas ou alteradas)

- **RN-SWAP-01 (Espera com motivo):** `CooldownState` passa a ser `{ startedAtMs: number | null; purpose: 'uninstall' | 'swap' | null }`.
  - Um estado antigo sem `purpose` e com `startedAtMs` preenchido é lido como `uninstall`, o comportamento de hoje.
  - Só existe uma espera por vez. `TRIGGER_EMERGENCY_COOLDOWN` com outra espera ativa devolve 409. Para trocar de motivo, o usuário cancela e começa de novo, e a contagem recomeça.
  - Repetir `TRIGGER_EMERGENCY_COOLDOWN` com o mesmo motivo é idempotente: devolve a espera atual, como hoje.
- **RN-SWAP-02 (O que cada espera libera):** quando `evaluateEmergencyCooldown(...).unlocked` for verdadeiro:
  - `purpose === 'uninstall'` libera só `UNINSTALL_AUTHORIZED` (comportamento atual).
  - `purpose === 'swap'` libera só o início de um novo pareamento **pelo Telegram** (`INITIATE_PAIRING` e `INITIATE_PAIRING_LINK`) sem `currentPartnerPassword`. Não libera a desinstalação nem as reduções da catraca.
  - **`PAIR_PARTNER` não é liberado pela espera.** Ele recebe a senha digitada no próprio app, e o usuário viraria o próprio Ajudante (A1). *(Decisão do autor da spec.)*
  - **Sem prazo para usar.** A liberação de uma espera `swap` concluída fica aberta até um pareamento se completar, porque só serve para parear. *(Decisão do autor da spec.)*
  - **Cofres perdidos:** o `repairingGate` (sem `partnerCredentials` e com tombstone) continua aceitando uma espera concluída de qualquer motivo. Esse caminho é recuperação, e não há Ajudante a proteger. O 403 do RN-SWAP-02 vale quando há credenciais. *(Decisão do autor da spec.)*
  - `TRIGGER_EMERGENCY_COOLDOWN` com `swap` e sem Ajudante pareado devolve 400, porque não há quem trocar. *(Decisão do autor da spec.)*
- **RN-SWAP-03 (Cancelamento):** novo comando IPC `CANCEL_EMERGENCY_COOLDOWN`.
  - Não exige credencial, porque cancelar só endurece.
  - Zera a espera (`startedAtMs: null, purpose: null`) e avisa o Ajudante pelo Telegram.
  - Não existe comando de cancelamento pelo Telegram. O Ajudante não tem veto (A2).
- **RN-SWAP-04 (Avisos ao Ajudante):** os avisos de hoje (no início e a cada 24 h) passam a dizer o motivo:
  - troca: "…pediu para trocar de Ajudante. Faltam N h. Se não foi combinado, converse com a pessoa."
  - desinstalação: o texto atual.
  - Na hora do cancelamento, o Ajudante recebe "A espera de <motivo> foi cancelada."
- **RN-SWAP-05 (Fim da troca):** quando o novo pareamento se completa depois de uma espera `swap`, ou com a senha do Ajudante atual:
  1. O Ajudante antigo recebe pelo bot uma mensagem final: "Você deixou de ser o Ajudante de <nome>."
     - Isso acontece só quando o `chatId` muda.
     - É enviada no melhor esforço: se a mensagem falhar, a troca continua.
  2. As credenciais antigas são substituídas pelas novas, como já acontece no pareamento atual: senha, `hmacSecret` e `recoveryCodeHashes`. Os códigos `REC-*` e os tokens `UNLOCK-*` antigos deixam de valer, porque o `hmacSecret` é novo. `usedTokens` continua sendo preservado, como hoje, e não faz mal.
  3. A espera é zerada.
  4. As regras e bloqueios não mudam.
- **RN-SWAP-06 (`/sair`):** `/sair` vindo do `chatId` pareado inicia uma saída em duas etapas.
  - O bot responde pedindo `/sair confirmar` em até 10 min. Isso evita sair por um toque acidental.
  - Ao confirmar, o daemon remove `partnerCredentials`, põe `paired: false`, mantém as regras e avisa o usuário no app.
  - Uma espera ativa continua correndo. Os avisos param, porque não há a quem avisar. *(Decisão do autor da spec.)*
  - O usuário fica sem Ajudante: as reduções continuam negadas, porque `canMutateProtectionRule` sem autorização nega.
  - Parear de novo é livre, porque não há credenciais a provar (ver o item 2 da seção 8).
  - O tombstone é atualizado para não disparar o `repairingGate` (423).
  - `/sair` entra na lista do `/ajuda`.
- **RN-SWAP-07 (Ritual de início, no app):** as duas esperas passam pelo mesmo ritual, um `<dialog>` com 3 passos:
  1. **O que acontece:** a proteção continua inteira, a espera dura 72 h e o Ajudante é avisado agora e a cada 24 h.
  2. **O que fica liberado no fim:** só o novo pareamento (troca) ou só a desinstalação (desinstalar). A catraca nunca afrouxa.
  3. **Confirmação:** campo de texto para a frase exata.
     - Troca: *"Quero trocar meu Ajudante e entendo que ele será avisado"*.
     - Desinstalar: *"Quero desinstalar o monBlock sem meu Ajudante"*.
     - Colar fica bloqueado (`paste` e `drop` com `preventDefault`).
     - A comparação ignora maiúsculas, espaços nas pontas e espaços repetidos. Acentos contam.
     - O botão final fica desabilitado até a frase bater.
  - O serviço não valida a frase. O ritual é atrito contra impulso, não um controle de segurança: o controle é a própria espera de 72 h, que o daemon impõe.

## 4. Telas (app)

A seção **Ajudante e recuperação** ganha o bloco **Trocar Ajudante**:

```
Trocar Ajudante
  ( ) Com o Ajudante atual: ele digita a senha e a troca é imediata   [Trocar agora]
  ( ) Sem o Ajudante: espera de 72 h, ele é avisado                    [Iniciar espera de troca]

Espera ativa: troca de Ajudante, faltam 61 h        [Cancelar espera]
(quando a espera termina) Espera concluída: pareie o novo Ajudante  [Parear novo Ajudante]
```

- **"Trocar agora"** abre o fluxo de pareamento atual com um campo a mais, "Senha do Ajudante atual", que é enviado como `currentPartnerPassword`.
- **"Parear novo Ajudante"** abre o mesmo fluxo de pareamento, sem a senha.
- O bloco atual **"Iniciar espera de emergência de 72 horas"** vira **"Iniciar espera para desinstalar"** e passa pelo ritual.
- Mostra o motivo e o tempo restante da espera ativa, com o botão **Cancelar espera**.
- A espera de troca e a de desinstalar se excluem: com uma ativa, o botão da outra fica desabilitado e explica o porquê.
- Acessibilidade: `<dialog>` nativo, foco preso, `Esc` cancela, contador e erros em `role="status"`, tokens existentes, sem cores novas.

## 5. Restrições

- A regra fica no daemon (A3). O renderer só reflete o estado.
- O relógio confiável e a regra de "72 h inteiras" continuam com `evaluateEmergencyCooldown`, sem alteração.
- O estado continua no `TripleStateStore` (cofres), e o schema muda de forma compatível (RN-SWAP-01).
- Os textos ao Ajudante não carregam dados novos além do motivo. A política de privacidade já cobre os avisos de proteção pelo Telegram.
- Sem dependência nova.

## 6. Abordagens consideradas

| | Abordagem | Trade-off | Decisão |
|---|---|---|---|
| A | Uma espera, com `purpose` | Reaproveita avisos, relógio e testes. Combina com "uma por vez" | **Escolhida pelo usuário** |
| B | Duas esperas independentes | Permite simultâneas (ninguém pediu) e duplica estado, avisos e testes | Descartada |
| C | Separar só no app | O IPC direto burla a regra | Descartada (A3) |

## 7. Critérios de aceite (BDD)

- **Dado** um Ajudante pareado, **quando** o usuário inicia a espera `swap` e 72 h passam, **então** `INITIATE_PAIRING_LINK` sem senha é aceito e `UNINSTALL_AUTHORIZED` sem senha é recusado com 403.
- **Dado** uma espera `uninstall` concluída, **quando** o usuário tenta parear um novo Ajudante sem senha, **então** recebe 403.
- **Dado** uma espera ativa, **quando** o usuário pede a outra espera, **então** recebe 409.
- **Dado** uma espera ativa, **quando** o usuário a cancela, **então** o estado volta a `null/null` e o Ajudante recebe o aviso de cancelamento.
- **Dado** a espera `swap` com 71 h 59 min, **quando** o usuário tenta parear sem senha, **então** recebe 403.
- **Dado** um estado salvo pela 0.13.0 com `cooldown: { startedAtMs: X }`, **quando** o daemon carrega o estado, **então** trata a espera como `uninstall`.
- **Dado** uma troca concluída, **quando** um código `REC-*` antigo é usado, **então** é recusado.
- **Dado** uma troca concluída, **então** o `chatId` antigo recebe a mensagem final, e uma falha no envio não desfaz a troca.
- **Dado** o Ajudante pareado, **quando** ele manda `/sair` e depois `/sair confirmar` em até 10 min, **então** as credenciais são removidas, as regras continuam e o app mostra "sem Ajudante".
- **Dado** `/sair` sem confirmação em 10 min, **então** nada muda.
- **Dado** o ritual aberto, **quando** o usuário cola a frase, **então** nada é colado e o botão continua desabilitado.
- **Dado** a frase digitada certa, só com maiúsculas e espaços diferentes, **então** o botão é habilitado.

## 8. Reversão (rollback)

- **Código:** reverter os commits e publicar uma correção nova. Não existe migração destrutiva: o campo `purpose` é aditivo, e o JSON do estado não tem validação estrita.
- **Downgrade de versão instalada (0.14 → 0.13):** a 0.13.0 ignora `purpose` e trata qualquer espera como desinstalação. Uma espera de troca em curso passaria a liberar a desinstalação ao fim das 72 h.
  - É risco aceito: instalar uma versão antiga exige conta de administrador, e essa conta já está fora do modelo de ameaça (limite documentado nos Termos).
  - Mitigação: a release nunca rebaixa versão, porque o updater só oferece versões maiores.
- **Falha no meio da troca:** o pareamento novo só grava as credenciais quando se completa, como hoje. Se falhar no meio, o Ajudante antigo continua valendo e a espera continua concluída.

## 9. Fica a cargo de quem construir

1. A ordem exata dos campos novos no estado e os nomes das mensagens de Problem Details, seguindo o padrão dos 4xx atuais.
2. Depois do `/sair`, como o `repairingGate` deixa parear de novo: reescrever o tombstone ou marcar a saída. Exigência: não dar 423 e não exigir 72 h.
3. Onde fica o estado pendente do `/sair confirmar`: em memória está bom, e se o daemon reiniciar, basta pedir de novo.
4. A forma do aviso ao usuário depois do `/sair`: banner ou status no painel, usando os componentes existentes.
5. Os testes: unitários do daemon para RN-SWAP-01 a 06 e teste do renderer para o ritual (colar bloqueado, frase, botão).

## 10. Documentação a atualizar junto

- `docs/domains/partner_accountability/business-rules.md`: máquina de estados (troca, cancelar, `/sair`) e as novas RNs.
- `docs/domains/partner_accountability/tech-design.md`: os comandos IPC.
- `README.md`: a seção do Ajudante.
- `CHANGELOG.md`.
- Resumo legal no app: a linha da "Espera de 72 horas" passa a citar os dois motivos.
- ADR: não precisa, porque é uma regra de domínio sobre um mecanismo existente. Registro no business-rules.
