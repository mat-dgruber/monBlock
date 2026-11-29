<!--
================================================================================
LOG DE MANUTENÇÃO DE DOCUMENTAÇÃO
--------------------------------------------------------------------------------
Data       | Autor          | Descrição
--------------------------------------------------------------------------------
2026-11-29 | Matheus Diniz  | Criação da ADR 0019: canal autenticado e cifrado entre o app e o monblockd (B2).
================================================================================
-->

# ADR 0019: Canal autenticado e cifrado entre o app e o `monblockd` no Windows (X25519 + Ed25519 + AES-256-GCM)

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | **Implementada** (2026-11-29) |
| **Decisores** | Matheus Diniz |
| **Tags** | `security`, `ipc`, `windows`, `crypto` |
| **Impacto Sistêmico** | Alto (todo o IPC app ↔ daemon no Windows) |
| **ADRs Relacionadas** | Substitui a verificação W21 (PowerShell/PPID) da ADR-0016; relatório `docs/ai/reports/2026-11-29-review-max-sistema.md` (B2) |

## Contexto

O `/review max` de 2026-11-29 confirmou em teste real que um processo **sem elevação** cria outra instância servidora de `\\.\pipe\monblockd` com o daemon rodando.

- **Causa:** a SDDL `(A;;GRGW;;;IU)`. Para pipes, `GENERIC_WRITE` inclui `FILE_CREATE_PIPE_INSTANCE`.
- **Consequência:** o Windows distribui as conexões entre as instâncias, e o app pode cair na impostora. Ali ela:
  - lê a **senha do Ajudante** (desinstalação, token do bot);
  - responde um `GET_STATE` falso, como `temporaryGrants:[{target:'*'}]`, que desliga a vigia.
- **Por que a W21 não pegava:** ela verificava outra conexão, não a do app, e o `GET_STATE` nem passava por ela.
- **Por que não bastava tirar o bit da DACL:** o Node abre o pipe com `GENERIC_WRITE`, que inclui o mesmo bit, e o app perderia a escrita.
- **Por que a primeira versão do plano não servia:** assinar um nonce era contornável por **relay**. O impostor repassa o desafio ao daemon verdadeiro e devolve a assinatura válida (goldfish-critic).

## Decisão

### Protocolo (`src/daemon/secure-channel.ts`; só `node:crypto`)

1. **Identidade de longo prazo.** O daemon gera um par **Ed25519** na primeira subida.
   - A privada fica em `DATA_DIR\daemon-ed25519.pem` (SYSTEM/Administradores).
   - A pública fica em `{app}\daemon.pub` (`%ProgramFiles%\monBlock`, só admin grava), regravada a partir da privada se sumir.
2. **Primeira linha da conexão.** App → `{"hello":{"v":1,"eph":X25519_app,"nonce":nA}}`.
3. **Resposta do daemon.** Daemon → `{"helloAck":{"eph":X25519_daemon,"nonce":nD,"sig":Ed25519(priv, "monblockd-v1"‖eph_app‖nA‖eph_daemon‖nD)}}`.
4. **Verificação e chaves de sessão.**
   - O app verifica a assinatura com a pública, lida **a cada conexão** de `path.dirname(process.execPath)\..\daemon.pub`. Nunca de variável de ambiente.
   - Os dois lados derivam `HKDF-SHA256(X25519, salt = nA‖nD, info = "monblockd-v1")`, com uma chave por direção.
5. **Frames.** Daí em diante, cada linha é `{"c": AES-256-GCM}`, com IV = contador de 64 bits e AAD = rótulo + direção. Tag inválida, frame repetido ou fora de ordem derruba a conexão.

### Regras

- **Cliente** (`DaemonClient`, `requireChannel`):
  - `online` só depois do handshake. Sem prova, `offline`, e nada é enviado, nem `GET_STATE`.
  - Ligado no Windows **instalado** (`app.isPackaged`), sem env nem argumento para desligar.
- **Servidor:**
  - aceita conexões sem `hello` (app antigo) por um release, o que é seguro porque quem exige o canal é o cliente;
  - com `hello`, só aceita frames cifrados.
- **`listen` resiliente:** se o pipe já existe (sequestro com o serviço parado), o daemon não cai.
  - Segue aplicando hosts e políticas.
  - Tenta abrir o pipe de novo com backoff de 5 a 60 s.
  - Registra `ipc.listen_failed`, e o drift `ipc:listen` vira alerta ao Ajudante.
- **Snapshot assinado:**
  - o `GET_STATE` traz `rulesSnapshot` (regras, sem grants), assinado com a mesma chave;
  - o app guarda e usa no boot com o daemon fora, só com a assinatura conferida e por até 7 dias.
- **Removido:** o app não chama mais a W21. O script continua instalado e coberto no E2E como camada extra, até ser removido.
- **macOS e Linux:** sem o canal. O socket fica em diretório `root:monblock 0750`, e o usuário não cria socket ali.

### Matriz de alternativas

| Alternativa | Fecha o relay | Viável |
| :--- | :--- | :--- |
| **Canal cifrado autenticado (escolhida)** | Sim (o relay só vê texto cifrado) | Sim |
| Tirar `FILE_CREATE_PIPE_INSTANCE` da DACL | Sim | Não: quebra a escrita do cliente Node |
| Assinar um nonce (v1 do plano) | **Não** | Sim |
| PID do servidor na própria conexão (addon nativo) | Não (o relay é cliente legítimo do daemon) | Frágil |

## Consequências

- **Ameaça fechada:** um usuário comum não lê nem altera o que o app troca com o daemon, nem com relay no meio.
- **Ameaça residual (fora do alcance desta ADR):** um app **falso ou modificado**, ou uma UI imitando o monBlock, que peça a senha ao Ajudante. A mitigação é de processo: o Ajudante digita a senha só no próprio celular (fluxo do Telegram). Fica no PRD de onboarding.
- **Admin local** pode trocar `daemon.pub` ou apagar o DATA_DIR. Isso está fora do modelo, porque admin já desliga tudo. A troca gera alerta de adulteração quando o par é regenerado.
- **Custo:** um handshake por conexão (o servidor fecha conexões ociosas em 5 s), cerca de 1 ms, e cifragem por frame bem abaixo de 1 ms.
- **Testes:**
  - unitários: handshake, chave errada, relay que troca a efêmera, frame alterado/repetido, snapshot;
  - integração com servidor e cliente reais: impostor, outra chave, **relay ativo gravando os bytes**, compatibilidade;
  - E2E Windows como SYSTEM: pública instalada, cliente com canal online, impostor recusado, pipe sequestrado sem derrubar o serviço e recuperação.
