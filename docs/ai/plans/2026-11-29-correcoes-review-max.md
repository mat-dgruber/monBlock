# Plano: correções do /review max (bloqueadores + importantes de segurança e confiabilidade)

- **Data:** 2026-11-29
- **Status:** PROPOSTO (aguarda /plan-criticize e aprovação)
- **Origem:** `docs/ai/reports/2026-11-29-review-max-sistema.md`. 3 bloqueadores confirmados e 18 importantes.
- **Branches:**
  - uma por fase (`fix/b1-categorias`, `fix/b3-cofres`, `feat/b2-auth-pipe`, `fix/seguranca-importantes`, `fix/confiabilidade`, `feat/onboarding-conta-padrao`);
  - cada uma com PR para `dev`, CI obrigatório e auto-merge.

## 1. Objetivo e critérios de aceite (BDD)

- **B1.** Um `MUTATE_RULES` com `enabledCategories: ["ADULT"]`, `[" adult"]` ou com id desconhecido **sem** o Ajudante, quando a categoria atual é `adult`, resulta em `adult` gravado (normalizado) ou em 403. Nunca em `adult` desativada.
- **B2.**
  - **Dado** um processo comum com uma instância impostora de `\\.\pipe\monblockd` (com o daemon rodando ou parado), **quando** o app conecta nela, **então** o app não envia comando nenhum (nem `GET_STATE`) e se marca `offline`. A vigia segue com as últimas regras conhecidas.
  - **E** com o daemon verdadeiro tudo funciona como hoje.
- **B3.** **Dado** EBUSY ou EACCES nos 3 cofres, **quando** roda o `tick()` ou um comando que grava, **então** nada é gravado, e a próxima leitura com sucesso devolve as credenciais do Ajudante e as listas intactas.
- **Segurança (importantes).**
  - 5 `MUTATE_RULES` com `partnerPassword` errada resultam em 429.
  - `VERIFY_OFFLINE_TOKEN` e `VERIFY_RECOVERY_CODE` com `target:'*'` vindos do IPC resultam em 400.
  - Instalar com `C:\ProgramData\monBlock` pré-criada pela pessoa deixa a pasta com dono Administradores e sem ACE da pessoa. O boot recusa qualquer ACE fora de SY e BA.
  - Disparar o cooldown de emergência e parar o serviço por mais de 15 min (mesmo parada limpa) geram alerta ao Ajudante.
- **Confiabilidade.**
  - Um `applyWebRules` que lança ainda manda o alerta de drift.
  - Um alerta só é marcado como enviado quando o envio dá certo.
  - A adulteração de cofre vira alerta.
  - A Camada 3 volta sozinha depois de falhas do helper (backoff) e mostra "Camada 3 desligada" na bandeja enquanto estiver fora.
  - O `Setup.exe` sai com código diferente de zero se o `install-service.ps1` falhar.
- **Onboarding.**
  - O app orienta a usar uma conta padrão do Windows (ou do macOS) com a senha de administrador guardada pelo Ajudante.
  - Avisa para reiniciar os navegadores que estavam abertos na instalação.

## 2. Fases

### Fase 1: B1, categorias normalizadas (pequena)

- **`MUTATE_RULES`** (`src/daemon/monblockd.ts` ~1451):
  - `enabledCategories` passa por `trim().toLowerCase()`, filtro por `KNOWN_CATEGORY_IDS` e dedupe, **antes** de `canMutateProtectionRule` e antes de gravar;
  - id desconhecido dá 400, sem ser ignorado em silêncio.
- **Defesa em profundidade:** `familyDnsFor`, `findCategoryForHost` e as categorias do enforcer comparam normalizado. Uma função `normalizeCategoryId` em `categories.ts` é usada por todos.
- **Migração:** no `loadAndReconcile`, normalizar `rules.enabledCategories` de estados já gravados. Corrige quem já foi afetado.
- **Testes:**
  - `["ADULT"]`, `[" adult"]` e `["adult","GAMBLING"]` sem Ajudante;
  - estado gravado com `"ADULT"` volta como `adult`.

### Fase 2: B3, cofres que não sobrescrevem em falha de E/S (pequena)

- **`ReconcileResult`** ganha `ioError: boolean`. Com ele ligado, o daemon fica em **modo só-leitura**:
  - `save()` lança `VaultUnavailableError`, sem gravar;
  - o `runTick` aplica as regras do estado fail-closed (adult + `lockIncognito`) **sem gravar**;
  - comandos que gravam respondem 503.
- O próximo tick tenta ler de novo e sai do modo só-leitura quando os cofres voltam.
- Log ERROR estruturado: `vault.io_error`.
- **Testes:**
  - EBUSY nos 3 cofres + `tick()` + `MUTATE_RULES`: nada gravado;
  - os cofres voltam: credenciais intactas.

### Fase 3: B2, autenticação do daemon na própria conexão (média; ADR-0019)

**Protocolo (Windows e macOS):**

- O daemon gera, na 1ª subida, um par **Ed25519** com `crypto.generateKeyPairSync`:
  - a **chave privada** fica no DATA_DIR (só SYSTEM/Administradores; no macOS, root 600);
  - a **chave pública** é gravada em `%ProgramFiles%\monBlock\daemon.pub` (Windows) ou em `/Library/Application Support/monBlock/daemon.pub`, com root:wheel 644 (macOS). Só admin altera esses caminhos.
- Novo comando `HELLO {nonce}`, em que o nonce tem 32 bytes aleatórios do app.
  - O daemon responde `{sig}`, com a assinatura de `"monblockd-hello-v1:" + nonce + ":" + pid`.
  - O app verifica com a pública (relida a cada conexão, sem cache: se a chave mudar, vale a nova).
- O `DaemonClient` faz o `HELLO` **logo depois do `connect` e antes de qualquer comando**, inclusive `GET_STATE`.
  - Assinatura inválida, ausente ou com timeout: destrói o socket e fica `offline`.
  - A vigia mantém as últimas regras conhecidas; a fase 5 cobre o boot com o cache.
- **Compatibilidade:** o daemon aceita comandos sem `HELLO` (clientes antigos). A segurança vem do **cliente** exigir a prova.
- **A W21 (PPID)** continua como camada extra. A DACL não muda: tirar `FILE_CREATE_PIPE_INSTANCE` quebraria a escrita do cliente Node, que abre com `GENERIC_WRITE`.
- **Rotação:** se o DATA_DIR for apagado (só um admin consegue), o daemon gera um par novo e regrava a pública. Fica registrado em log WARN e, com Ajudante pareado, gera alerta de adulteração.
- **Ciclo de vida da chave:**
  - a desinstalação apaga `daemon.pub` (pasta do app) e a chave privada (DATA_DIR);
  - `uninstall.ps1` e `uninstall.sh` conferem.

**Testes:**

- unitários do handshake: assinatura válida, nonce diferente, assinatura de outra chave, timeout, servidor que manda comando antes;
- **E2E Windows:** impostor sem elevação com o serviço **rodando** e **parado**; o app (cliente) recusa;
- **E2E macOS:** socket impostor num caminho alternativo; o cliente com a pública verdadeira recusa;
- **teste real nesta máquina:** o `pipe-impostor2.ps1` do review cria a instância e o app não envia nada a ela (log `hello.failed`).

### Fase 4: importantes de segurança (pequenas, um commit cada)

1. `partnerPassword` entra em `carriesPartnerCredential` (rate limit) e em `SECRET_FIELDS`/`SECRET_COMMANDS` do cliente.
2. `VERIFY_OFFLINE_TOKEN` e `VERIFY_RECOVERY_CODE` recusam `target:'*'`.
   - O alvo vem do pedido salvo (`unblockRequests` pelo `challengeCode`) quando existir.
   - Pôr o domínio dentro do MAC fica fora (muda o formato que o Ajudante usa; plano próprio).
3. **Dono do DATA_DIR:**
   - `install-service.ps1` roda `icacls /setowner *S-1-5-32-544 /T` + `/reset` antes do `/grant:r`;
   - `ensureDataDirAcl` passa a **lista de permissão** (só SY e BA, dono BA ou SY); fora disso, modo fail-closed + log.
4. **Alertas ao Ajudante:**
   - ao iniciar o cooldown de emergência e a cada 24 h enquanto ele durar;
   - intervalo de heartbeat maior que 15 min **mesmo** com `cleanShutdown`, exceto desligamento do sistema (`SERVICE_CONTROL_PRESHUTDOWN` no WinSW, ou `shutdown` no macOS).
5. **Executáveis do sistema por caminho absoluto** no processo SYSTEM: `reg`, `icacls`, `schtasks`, `ipconfig`.
6. **`CHECK_PAIRING_STATUS`** mascara o `chatId`; o `ruleLabel` do pedido de liberação passa a ser calculado no daemon.

### Fase 5: confiabilidade e falhas silenciosas

1. **`runTick`:**
   - `applyWebRules` em try/catch (falha vira `apply:<erro>` no drift);
   - `lastDriftAlertMs` só com `ok` do envio;
   - `tamperDetected` vira alerta;
   - drift sempre em log WARN.
2. **IPC:** o `.catch` do `ipc-server` registra `{type, err}` em ERROR.
3. **Camada 3:**
   - o `watcher-loop` não para de vez: backoff de 5, 15 e 60 min;
   - o helper conta timeouts seguidos de probe (5 ou mais → `degraded` + aviso único);
   - estado "Camada 3 desligada" na bandeja;
   - cache local das últimas regras (só leitura, sem segredos) para o boot com o daemon fora.
4. **Desinstalação:**
   - `rollbackHostsFromBackup` usa `replaceFileFromTemp`;
   - `restoreSystemCleanState` com passos isolados;
   - o estado `uninstallPending` suspende o watchdog;
   - `onUninstalled` com falha responde 500;
   - `uninstall.ps1` copiado para `%ProgramData%\monBlock-uninstall\` antes de apagar `{app}`.
5. **Hosts:** a desinstalação remove só o bloco pelos marcadores; o backup é o último recurso e nunca é gravado com o marcador.
6. **Instalador:** `install-service.ps1` em `CurStepChanged(ssPostInstall)` com `Exec` + `ResultCode`; falha mostra erro e sai com código diferente de zero.
7. **macOS e Linux:** `execFile` com `timeout: 30_000`; o executor Linux como root lança e registra o erro.
8. **App Electron:**
   - `assertTrustedSender` em todos os `ipcMain.handle`;
   - `validateNavigationUrl` com caminho absoluto;
   - "reinstalar serviço" por plataforma;
   - `query-session-end` no Windows.

### Fase 6: onboarding (UI)

- **Passo novo no onboarding:**
  - "Use uma **conta padrão** no dia a dia; a senha de administrador fica com o seu Ajudante", com o link para as configurações de contas do Windows e do macOS;
  - o app detecta se a conta atual é administradora (Windows: grupo S-1-5-32-544 no token; macOS: grupo `admin`) e mostra um alerta não bloqueante.
- **Aviso pós-instalação:** "Reinicie os navegadores abertos (Dia, Firefox…) para a proteção valer".

## 3. Fora do escopo (plano próprio: cadeia de suprimentos e release)

- assinatura Authenticode e notarização no macOS (precisa de certificado, com custo);
- workflow de release com proveniência/SBOM;
- actions fixadas por SHA;
- Node fixado na versão exata;
- verificação de assinatura no atualizador;
- E2E de upgrade.

## 3a. Restrições

- **Sem dependência nova de runtime:** Ed25519 e `randomBytes` vêm do `node:crypto`, e os ACLs usam `icacls`/`whoami` do sistema.
- **Latência:**
  - o handshake da fase 3 cabe em ≤ 50 ms no p95 por conexão, com timeout de 2 s;
  - nenhum comando novo bloqueia a fila serializada do daemon por mais de 30 s (timeouts explícitos).
- **Concorrência:** o modo só-leitura da fase 2 e o `uninstallPending` da fase 5 são lidos dentro da fila serializada, sem corrida com o tick.
- **Zero segredo novo em log:** chave privada e nonce nunca vão para log; a pública pode.
- **Compatibilidade:** daemon novo com app antigo e app novo com daemon antigo não podem quebrar a proteção. O pior caso aceito é o app `offline`, nunca "Proteção ativa" falsa.

## 4. Riscos e casos de borda

- **B2, chave pública ausente** (instalação antiga sem a fase 3): o app fica `offline` até o daemon novo subir.
  - O instalador grava a pública na primeira subida do daemon novo.
  - O app tenta a cada 5 s, e o status "verificando proteção" não pode virar "Proteção ativa".
- **B2, desempenho:** o handshake custa uma assinatura e uma verificação Ed25519 por conexão (~0,1 ms). O cliente é persistente, com uma conexão por vida.
- **B3, o modo só-leitura prolongado** (antivírus travando sempre): o daemon impõe o fail-closed sem gravar. O log ERROR repetido entra no throttle do alerta.
- **Fase 4.4, falso positivo** de "ficou inativo" em reinício do Windows: diferenciar pelo `PRESHUTDOWN`; se o WinSW não expuser, aceitar o alerta com o texto "o PC pode ter sido reiniciado".
- **Fase 6, detecção de admin com UAC:** o token filtrado não mostra Administradores. Usar `whoami /groups` (grupo presente, mesmo "desabilitado") ou `NetUserGetLocalGroups`.

## 5. Rollback

- Cada fase é um PR revertível.
- A fase 3 tem um interruptor no cliente (`requireDaemonProof`, padrão ligado depois do teste real). O daemon é compatível com clientes antigos.

## 6. Ordem e verificação

1. Fase 1 → PR, CI, reinstalar aqui, teste real (envio de `"ADULT"` pelo pipe, que deve ser recusado ou normalizado).
2. Fase 2 → PR, CI (teste unitário de EBUSY).
3. Fase 3 + ADR-0019 → PR, CI com os E2E novos, teste real do impostor.
4. Fases 4, 5 e 6 → um PR por fase.
5. Release 0.12.0 (pré-release) com o CHANGELOG.
