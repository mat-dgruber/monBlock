# Domínio de Responsabilidade Compartilhada e Ajudante (`partner_accountability`): Regras de Negócio (Business Rules)

---

## 1. Regras de Validação e Formatação

O módulo `src/domain/partner-guard.ts` implementa regras formais e criptográficas para impedir bypasses por força bruta, ataques de *timing*, reutilização de tokens (*replay*) ou adulteração de relógio:

*   **RN-PARTNER-01 (Catraca Unidirecional `Append-Only` — `ADR-0003`):** A função `canMutateProtectionRule({ current, next, partnerAuthorized })` permite livremente qualquer transição que apenas expanda `enabledCategories`, `blockedDomains`, `keywords` ou ative `lockIncognito`. Qualquer uma das 5 reduções abaixo sem `partnerAuthorized: true` é bloqueada com mensagem explicativa:
    1. Desativar categoria ativa (`current.enabledCategories` ausente em `next.enabledCategories`).
    2. Remover domínio bloqueado (`current.blockedDomains` ausente em `next.blockedDomains`).
    3. Remover palavra-chave (`current.keywords` ausente em `next.keywords`).
    4. Adicionar domínio na `allowlistDomains` (`next.allowlistDomains` não presente em `current.allowlistDomains`).
    5. Desativar `lockIncognito` (`current.lockIncognito === true` e `next.lockIncognito === false`).
*   **RN-PARTNER-02 (Derivação Lenta `scrypt` + Comparação em Tempo Constante):** `hashPartnerPassword()` gera salt aleatório de 16 bytes (`crypto.randomBytes(16)`) e deriva chave de 64 bytes com `N: 16384, r: 8, p: 1`. `verifyPartnerPassword()` valida o prefixo `scrypt$`, o comprimento de 64 bytes do buffer hexadecimal e executa `crypto.timingSafeEqual(derived, expected)`.
*   **RN-LIM-02 (Tokens `HMAC-SHA256` Anti-Replay com Escopo de Duração):** `generateChallengeToken(secret, challengeCode, duration)` calcula `HMAC-SHA256(secret, "${challengeCode}:${duration}")`, extrai os 10 primeiros caracteres hexadecimais em maiúsculas e formata `UNLOCK-<DURATION>-<MAC10>`. `verifyChallengeToken()` rejeita imediatamente qualquer token já presente em `usedTokens` e, ao validar com sucesso via `crypto.timingSafeEqual`, insere o token em `usedTokens` no mesmo ciclo síncrono.
*   **RN-PARTNER-03 (Kit de Emergência de 5 Códigos de Uso Único):** `generateRecoveryKit()` produz exatamente 5 códigos no padrão `REC-<6_HEX>-<6_HEX>` (24 bits de entropia em cada metade) e retorna `{ plainCodes, hashedCodes }`, onde cada item de `hashedCodes` recebe hash `scrypt` individual.
*   **RN-PARTNER-04 (Cooldown Time-Lock de 72h *Fail-Closed*):** `evaluateEmergencyCooldown(startedAtIso, nowMs)` exige o transcurso integral de `72 * 3600 * 1000` ms (`259.200.000` ms). Se `startedAtIso` for inválido (`NaN`), `nowMs` for inválido ou o relógio for atrasado (`nowMs < startMs`), a função opera em modo *fail-closed* retornando `{ unlocked: false, remainingHours: 72 }`.
*   **RN-PARTNER-05 (Pareamento Delegado via Telegram & Custódia Exclusiva de Códigos — `ADR-0005`):** O pareamento inicial não aceita entrada de senha pelo usuário no cliente Electron. O daemon despacha convite ao Telegram do Ajudante solicitando `/senha <senha>`. Ao receber a senha via long-polling com validação de `chatId` (`crypto.timingSafeEqual`), o daemon deriva credenciais, gera os 5 códigos `REC-*`, despacha os códigos exclusivamente ao Telegram do Ajudante (`sendEmergencyKit`) e apaga a mensagem com a senha (`deleteMessage`). O Renderer nunca recebe nem exibe os códigos plain-text.

### 1.1. Tabela de Validações

| Campo / Parâmetro | Formato / Regra | Obrigatório | Mensagem de Erro / Comportamento |
| :--- | :--- | :--- | :--- |
| `storedHash` | `scrypt$<32_hex_salt>$<128_hex_derived>` | Sim | Retorna `false` em `verifyPartnerPassword()` se malformado |
| `duration` (`UnlockDuration`) | `'15m' \| '60m' \| 'permanent'` | Sim | Codificado no prefixo `UNLOCK-15M-`, `UNLOCK-60M-` ou `UNLOCK-PERMANENT-` |
| `token` (Desafio-Resposta) | `UNLOCK-(15M\|60M\|PERMANENT)-[0-9A-F]{10}` | Sim | `{ valid: false }` se MAC divergir ou se constar em `usedTokens` |
| `recoveryCode` | `REC-[0-9A-F]{6}-[0-9A-F]{6}` | Sim | Validado via `verifyPartnerPassword(code, hashedCode)` e removido após uso |
| `startedAtIso` | Timestamp ISO-8601 válido | Sim | Em caso de `NaN`, retorna `{ unlocked: false, remainingHours: 72 }` |

---

## 2. Máquina de Estados e Ciclo de Vida

```mermaid
stateDiagram-v2
    [*] --> Unpaired : Instalação Limpa
    Unpaired --> ActivePaired : Onboarding concluído (Senha + Telegram + Kit 5 Códigos)
    ActivePaired --> ChallengePending : Usuário solicita redução de regra / desbloqueio
    ChallengePending --> ActivePaired : Ajudante Nega ou Token Inválido
    ChallengePending --> UnlockedTemp : Token UNLOCK-15M / UNLOCK-60M validado
    ChallengePending --> ActivePaired : Token UNLOCK-PERMANENT aplica mutação e reativa guarda
    UnlockedTemp --> ActivePaired : Timer expira (15m ou 60m)
    ActivePaired --> Cooldown72h : Espera para desinstalar (purpose uninstall) após o ritual
    Cooldown72h --> ActivePaired : Cancelada pelo Usuário (o Ajudante não tem veto)
    Cooldown72h --> Unpaired : 72 horas concluídas e desinstalação autorizada
    ActivePaired --> SwapCooldown72h : Espera de troca (purpose swap) após o ritual
    SwapCooldown72h --> ActivePaired : Cancelada pelo Usuário
    SwapCooldown72h --> ActivePaired : 72 horas concluídas e novo Ajudante pareado (sem a senha do anterior)
    ActivePaired --> ActivePaired : Troca imediata com a senha do Ajudante atual
    ActivePaired --> Unpaired : Ajudante envia /sair e /sair confirmar (regras continuam travadas)
```

### 2.1. Troca de Ajudante e saída do Ajudante (spec `docs/ai/specs/2026-12-10-troca-de-ajudante-design.md`)

*   **RN-SWAP-01 (Motivo da espera):** `CooldownState { startedAtMs, purpose: 'uninstall' | 'swap' | null }`. Estado sem `purpose` (0.13.0 ou anterior) vale como `uninstall`. Só uma espera por vez: pedir a outra devolve `409`; repetir o mesmo motivo é idempotente (mesmo `startedAtMs`). Motivo fora da lista devolve `400`.
*   **RN-SWAP-02 (O que cada espera libera):** a espera `swap` concluída libera só `INITIATE_PAIRING` e `INITIATE_PAIRING_LINK` sem `currentPartnerPassword`; não libera `PAIR_PARTNER` nem a desinstalação. A espera `uninstall` libera só a desinstalação. Nenhuma espera afrouxa regras. Espera `swap` sem Ajudante pareado devolve `400`.
*   **RN-SWAP-03 (Cancelar):** `CANCEL_EMERGENCY_COOLDOWN` não exige credencial (cancelar só endurece) e avisa o Ajudante. O Ajudante não tem comando para cancelar: sem veto.
*   **RN-SWAP-04 (Avisos com motivo):** o aviso inicial e o lembrete de 24 h dizem se a espera é para trocar de Ajudante ou para desinstalar.
*   **RN-SWAP-05 (Troca concluída):** o Ajudante anterior recebe "Você deixou de ser o Ajudante no monBlock." (melhor esforço, depois de gravar as credenciais novas). Credenciais e kit `REC-*` novos invalidam os antigos; `usedTokens` é preservado; a espera é zerada.
*   **RN-SWAP-06 (`/sair`):** o Ajudante envia `/sair` e depois `/sair confirmar` em até 10 minutos, do chat pareado. O daemon remove as credenciais (`paired: false`), mantém as regras e a espera em curso, e marca o tombstone com `resigned` (re-parear não exige o mesmo chat nem 72 h).
*   **Risco aceito (troca sem o Ajudante):** depois da espera `swap`, nada impede a pessoa de parear uma conta dela mesma e virar o próprio Ajudante. O efeito é o mesmo da espera para desinstalar (72 h com o Ajudante avisado a cada 24 h), então não cria um caminho mais curto; a separação entre as esperas só limita o que cada uma libera.
*   **`/sair` só em chat privado:** num grupo pareado, qualquer membro poderia tirar o Ajudante e liberar um re-pareamento sem 72 h.
*   **RN-SWAP-07 (Ritual no app):** as duas esperas passam por um diálogo de 3 passos (o que acontece, o que fica liberado, frase digitada sem colar). Frases: "Quero trocar meu Ajudante e entendo que ele será avisado" e "Quero desinstalar o monBlock sem meu Ajudante". O serviço não valida a frase: o controle é a espera.

---

## 3. Matriz de Permissões e Acessos

| Papel / Perfil | Operação / Ação no Domínio `partner_accountability` | Permissão | Regra de Escopo / Observação |
| :--- | :--- | :--- | :--- |
| **Usuário Protegido** | Solicitar desbloqueio ou gerar `challengeCode` | Permitido | Sujeito a deduplicação por `Idempotency-Key` e rate limit |
| **Usuário Protegido** | Iniciar espera de 72h (desinstalar ou trocar de Ajudante) | Permitido | Mantém bloqueio 100% ativo por 72h e notifica o Ajudante; uma espera por vez |
| **Usuário Protegido** | Cancelar a espera de 72h | Exclusivo | Sem credencial; o Ajudante é avisado e não pode cancelar |
| **Ajudante (Telegram)** | Deixar de ser o Ajudante (`/sair` + `/sair confirmar`) | Exclusivo | Só do chat pareado, confirmação em até 10 min; regras continuam travadas |
| **Usuário Protegido** | Reduzir proteção sem token/senha do Ajudante | **Negado (`403`)** | Bloqueado por `canMutateProtectionRule()` |
| **Ajudante (Telegram / Senha)** | Emitir `UNLOCK-15M`, `UNLOCK-60M`, `UNLOCK-PERMANENT` ou `/reset_senha` | Exclusivo | Autenticado via `telegramChatId` pareado ou `hmacSecret` |
| **Portador do Kit Nível 2** | Consumir código `REC-XXXXXX-XXXXXX` | Uso Único | Invalida o código consumido imediatamente após sucesso |

---

## 4. Auditoria, Rastreabilidade e Privacidade

*   **Privacidade e Dignidade no Raio-X (Blur + Spoiler):** Quando um bloqueio gera alerta para o Ajudante no Telegram, o *screenshot* opcional da janela recebe desfoque gaussiano (`blur(24px)`) antes do envio e utiliza `has_spoiler: true` na API do Telegram, impedindo exposição acidental de dados bancários, mensagens privadas ou conteúdo sensível, enquanto registra o evento de auditoria com timestamp UTC e regra acionada.
*   **Zero Armazenamento de Senhas ou Códigos em Texto Plano:** Nem a senha do Ajudante nem os 5 códigos `REC-*` são salvos em texto claro em disco, logs ou memória persistente; apenas os hashes `scrypt` com salt individual são armazenados.
*   **Comparação Criptográfica em Tempo Constante:** Todas as verificações de senha (`verifyPartnerPassword`) e de tokens (`verifyChallengeToken`) utilizam `crypto.timingSafeEqual`, eliminando canais laterais de tempo (*timing side-channels*).
