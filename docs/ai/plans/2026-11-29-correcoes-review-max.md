# Plano v2: correções do /review max (bloqueadores + importantes de segurança e confiabilidade)

- **Data:** 2026-11-29
- **Status:** PROPOSTO v2. O /plan-criticize deu 0/100 na v1, e o goldfish-critic deu NÃO APTO na v1; esta versão incorpora os achados dele. Aguarda aprovação.
- **Origem:** `docs/ai/reports/2026-11-29-review-max-sistema.md`. 3 bloqueadores confirmados e 18 importantes.
- **Branches:** uma por fase (`fix/b1-entrada-mutate`, `fix/b3-cofres`, `feat/b2-canal-autenticado`, `fix/seguranca-importantes`, `fix/confiabilidade`), cada uma com PR para `dev`, CI obrigatório e auto-merge.

## Mudanças em relação à v1 (goldfish-critic)

- **Fase 3 trocada.** Assinar um nonce **não** fecha o B2: um impostor-relay passa o HELLO ao daemon real, devolve a assinatura válida e lê as senhas em claro. A v2 usa um **canal autenticado e cifrado**: X25519 efêmero assinado por Ed25519 sobre o transcript, e todos os frames em AES-256-GCM com contador. Um relay vira só um cano cego.
- **Fase 3 ganhou:**
  - pública lida de um caminho que **não** vem de `process.env.ProgramFiles` (variável do usuário; `main.ts:290`);
  - daemon que **não morre** se o `listen` falhar por pipe sequestrado (`entry.ts:321-323` hoje lança);
  - status `online` só depois do handshake;
  - interruptor fixo no build;
  - ameaça residual (UI falsa, app modificado) registrada no ADR;
  - **sem** handshake no macOS: o socket fica em diretório `root:monblock 0750` e o usuário não cria socket ali.
- **Fase 2 ganhou:**
  - trava de escrita **no `TripleStateStore`** (save, cura, tombstone);
  - só-leitura com **qualquer** `ioError` e menos de 3 leituras válidas (evita regredir a um cofre antigo);
  - `clockRestored` não é marcado com `ioError`;
  - aplicação do último estado bom em memória, unido ao fail-closed;
  - rate limit em memória e estado `degraded`;
  - EACCES distinguido de "não existe".
- **Fase 1 ganhou:**
  - **validação de schema** do `cmd.rules` (hoje tipos errados dão 500 ou gravam `lockIncognito:"no"`);
  - keywords gravadas normalizadas;
  - ids desconhecidos **já presentes** no estado são tolerados;
  - migração no boot do daemon (não no store);
  - sem normalização espalhada nos consumidores (corte).
- **Reordenação:**
  - o rate limit do `partnerPassword` entra na fase 1;
  - o cache de regras para o boot entra na fase 3, assinado pela chave do daemon.
- **Fase 4:**
  - pasta de dados pré-criada vai para **quarentena** e é recriada (não "consertada");
  - o boot confere dono e filhos;
  - o alerta de parada usa `os.uptime()` (houve boot dentro da lacuna?) no lugar do PRESHUTDOWN, que não foi verificado.
- **Fase 6 (onboarding)** virou PRD separado: é UI e não bloqueia segurança.

## 1. Critérios de aceite (BDD)

- **B1.** Sem o Ajudante, com `adult` ativa, `MUTATE_RULES` com:
  - `["ADULT"]` / `[" adult"]` → grava `adult` (normalizado), nunca desativa;
  - tipos errados (`enabledCategories:"adult"`, `[1]`, `rules` ausente, `lockIncognito:"no"`) → 400, sem 500 e sem gravar;
  - id desconhecido **novo** → 400; id desconhecido **já presente** no estado → tolerado.
- **Rate limit:** 5 `MUTATE_RULES` com `partnerPassword` errada → 429.
- **B2 (Windows).** Com o daemon **rodando**, um processo comum faz relay entre o app e o daemon real (cria instância, conecta no daemon, repassa bytes). **Então:**
  - o impostor não consegue ler nenhum comando nem resposta (só vê texto cifrado);
  - qualquer alteração de byte derruba a conexão (GCM);
  - o app nunca envia segredo em claro.
- **B2, daemon parado** com instância impostora: o app fica `offline` (handshake falha) e nunca mostra "Proteção ativa".
- **B2, pipe sequestrado** (impostor cria a 1ª instância antes do daemon): o daemon **continua** aplicando hosts e políticas, tenta o `listen` de novo com backoff, registra ERROR e alerta o Ajudante.
- **B3.** EBUSY/EACCES em 1, 2 ou 3 cofres → nenhuma gravação até as 3 leituras voltarem válidas:
  - nem `save`, nem cura, nem tombstone, nem relógio;
  - as regras aplicadas são o último estado bom em memória unido ao fail-closed;
  - o `GET_STATE` informa `degraded`;
  - a próxima leitura boa devolve credenciais e listas intactas.
- **Importantes de segurança:**
  - `target:'*'` vindo do IPC em token offline ou código de recuperação → 400;
  - pasta de dados pré-criada com dono que não é SY/BA → renomeada para quarentena e recriada pelo instalador;
  - o boot recusa dono ou ACE fora de SY/BA na raiz e nos filhos;
  - cooldown de emergência e lacuna de heartbeat maior que 15 min sem boot do SO dentro (`os.uptime()`) → alerta ao Ajudante.

## 2. Fases

### Fase 1: entrada do `MUTATE_RULES` (B1) + rate limit (pequena)

- **Schema** em `MUTATE_RULES`, antes de tudo:
  - `rules` objeto;
  - `enabledCategories`, `blockedDomains`, `allowlistDomains` e `keywords` com `isStringArray` e limites (mesma função de `monblockd.ts:272`);
  - `lockIncognito` boolean.
  - Falha → 400.
- **Normalizar na fronteira, antes da catraca e antes de gravar:**
  - categorias: `trim().toLowerCase()`, dedupe; novas aceitas só se estiverem em `KNOWN_CATEGORY_IDS`; as já presentes no estado atual são toleradas;
  - keywords: `trim().toLowerCase()`, dedupe;
  - domínios e allowlist continuam com `sanitizeAndNormalizeUrl`.
  - Domínio **já gravado** que não sanitiza é mantido como está, para não virar 403 eterno.
- **Migração no boot do daemon:** normaliza categorias e keywords do estado carregado e grava explicitamente (fora do store; respeita o só-leitura da fase 2).
- **`partnerPassword`:** entra em `carriesPartnerCredential` (`monblockd.ts:245-250`) e em `SECRET_FIELDS`/`SECRET_COMMANDS` (`daemon-client.ts:15-23`).
- **Testes:** os casos do BDD de B1 e do rate limit; migração de `"ADULT"` gravado.

### Fase 2: cofres em falha de E/S (B3)

- **`TripleStateStore`:**
  - `readVault` separa ENOENT (não existe) de qualquer outro erro, inclusive EACCES no diretório (`state-store.ts:330`);
  - o `ReconcileResult` traz `ioError`;
  - com `ioError` e menos de 3 leituras válidas, o store entra em **somente-leitura**;
  - `save`, `writeVaultAtomically`, cura, `writeTombstone` e `clearTombstone` lançam `VaultUnavailableError` sem tocar em disco.
  - O próximo `loadAndReconcile` com 3 leituras válidas sai do modo.
- **Daemon:**
  - com `ioError`, `clockRestored` não é marcado;
  - o tick aplica o **último estado bom em memória** (do último `loadState` válido desta execução) unido ao fail-closed (adult + `lockIncognito`), sem gravar;
  - comandos que gravam → 503;
  - `GET_STATE` → `{degraded:true}` e a UI mostra "Proteção em modo de segurança";
  - o rate limit de autenticação ganha um contador em memória que vale no só-leitura.
- **Log:** ERROR `vault.io_error` com throttle.
- **Testes:**
  - EBUSY em 3 e em 2 de 3 (um válido e antigo): nenhuma escrita, sem regressão;
  - EACCES no diretório não vira "inicialização limpa";
  - os cofres voltam → credenciais intactas;
  - relógio não regravado.

### Fase 3: canal autenticado e cifrado entre app e daemon no Windows (B2; ADR-0019)

**Chaves:**

- O daemon gera um par **Ed25519** de longo prazo:
  - a privada fica no DATA_DIR (SY/BA);
  - a **pública** fica em `%ProgramFiles%\monBlock\daemon.pub`, que só admin grava, e é **regravada a partir da privada** se sumir (upgrade).
- O app acha a pública **sem variável de ambiente**: `path.dirname(process.execPath)` empacotado (`{app}\app\monBlock.exe` → `{app}\daemon.pub`), com fallback para a pasta conhecida via `SHGetKnownFolderPath(FOLDERID_ProgramFiles)`.
- Vale o mesmo para o `pipe-server-check.ps1` enquanto a W21 existir.

**Handshake** (`node:crypto`, sem dependência nova):

1. App → `HELLO {v:1, appEph: X25519 pública efêmera, nonceA}`.
2. Daemon → `{daemonEph, nonceD, sig: Ed25519(privada, transcript)}`, com `transcript = "monblockd-v1" || appEph || nonceA || daemonEph || nonceD`.
3. O app verifica a `sig` com a pública. Os dois derivam `k = HKDF-SHA256(X25519(eph), salt = nonceA||nonceD, info = "monblockd-v1")` → chaves por direção.
4. Daí em diante cada frame é `AES-256-GCM(chave da direção, IV = contador de 96 bits, AAD = tipo)`. Contador fora de ordem ou tag inválida derruba a conexão.

**Cliente:**

- `online` só depois do handshake (hoje é no `connect`, `daemon-client.ts:122-127`);
- handshake a cada (re)conexão (o servidor fecha conexões ociosas em 5 s, `ipc-server.ts:79,87`);
- daemon antigo (400 no `HELLO`) → `offline`, nunca `online`.

**Servidor:**

- aceita `HELLO` e então só frames cifrados nessa conexão;
- conexões sem `HELLO` continuam aceitas por um release (app antigo), o que é seguro porque a proteção vem do **cliente** exigir o canal.

**`listen` resiliente:** se o pipe já existe (sequestrado), o daemon **não** lança:

- segue com o watchdog, hosts e políticas;
- tenta o `listen` de novo com backoff de 5 s → 60 s;
- registra ERROR e alerta o Ajudante uma vez por hora.

**Interruptor:** `requireDaemonChannel` é constante de build (padrão ligado), não lido de env nem de argumento.

**Cortes:**

- a W21 (PowerShell/PPID por conexão) sai quando o canal estiver no ar;
- **macOS fica fora:** socket em diretório `root:monblock 0750`.

**Cache de regras para o boot com o daemon fora** (era a 5.3):

- o daemon assina (Ed25519) um snapshot `{rules, issuedAt}` sem segredos e o app guarda no perfil;
- no boot sem daemon, o app usa o snapshot **só se a assinatura conferir e tiver menos de 7 dias**;
- grants nunca entram no snapshot (só endurece).

**ADR-0019:** registra o protocolo e a ameaça residual. Uma **UI falsa** ou um app modificado que peça a senha ao Ajudante não é resolvido por autenticação do pipe. A mitigação é orientar o Ajudante a só digitar a senha no próprio celular (fluxo Telegram), que fica como item do PRD de onboarding.

**Testes:**

- **unitários:**
  - handshake com chave errada, transcript alterado, frame alterado ou reordenado (GCM/contador);
  - daemon antigo (400 vira `offline`);
  - `online` só depois do handshake;
  - pública ausente vira regravada;
- **E2E Windows:**
  1. **relay ativo** sem elevação, com o daemon rodando, repassando bytes: o app funciona, mas o relay só vê texto cifrado (o teste confere que o relay não acha `password` nem JSON nos bytes);
  2. impostor que responde sozinho com o daemon parado: app `offline`;
  3. pipe sequestrado antes do boot: o daemon segue aplicando hosts e registra ERROR;
- **teste real nesta máquina:** o `pipe-impostor2.ps1` do review, mais um relay simples.

### Fase 4: importantes de segurança

1. `VERIFY_OFFLINE_TOKEN` / `VERIFY_RECOVERY_CODE`: recusam `target:'*'` vindo do IPC; o alvo vem do pedido salvo (`unblockRequests` pelo `challengeCode`) quando existir. Domínio dentro do MAC fica fora (muda o fluxo do Ajudante; plano próprio).
2. **DATA_DIR:**
   - o `install-service.ps1` renomeia uma pasta pré-existente com dono que não é SY/BA para `monBlock.quarentena-<data>` e recria a pasta com dono BA e ACL só SY/BA (sem herança);
   - o boot (`ensureDataDirAcl`) confere **dono e ACEs** da raiz e dos filhos (`db`, `run`, `logs`) por lista de permissão; fora dela, fail-closed + ERROR.
3. **Alertas ao Ajudante:**
   - cooldown de emergência iniciado (e a cada 24 h);
   - lacuna de heartbeat maior que 15 min **sem boot do SO dentro dela** (`Date.now() - os.uptime()*1000 > lastHeartbeatMs`), mesmo com `cleanShutdown`.
4. **Executáveis do sistema por caminho absoluto** no processo SYSTEM: `reg`, `icacls`, `schtasks`, `ipconfig`.
5. **`CHECK_PAIRING_STATUS`** mascara o `chatId`; o `ruleLabel` do pedido de liberação passa a ser calculado no daemon.

### Fase 5: confiabilidade e falhas silenciosas

1. **`runTick`:**
   - `applyWebRules` em try/catch (vira drift `apply:<erro>`);
   - `lastDriftAlertMs` só com `ok` do envio;
   - `tamperDetected` vira alerta;
   - drift sempre em WARN.
2. **IPC:** o `.catch` do `ipc-server` registra `{type, err}` em ERROR.
3. **Camada 3:**
   - o `watcher-loop` não para de vez (backoff de 5, 15 e 60 min);
   - o helper conta timeouts seguidos (5 ou mais → `degraded` + aviso único);
   - "Camada 3 desligada" na bandeja.
4. **Desinstalação:**
   - `rollbackHostsFromBackup` com `replaceFileFromTemp`;
   - passos isolados em `restoreSystemCleanState`;
   - `uninstallPending` suspende o watchdog;
   - `onUninstalled` com falha responde 500;
   - `uninstall.ps1` roda de `%ProgramData%\monBlock-uninstall\`.
5. **Hosts:** a desinstalação remove só o bloco pelos marcadores; o backup é o último recurso e nunca é gravado com o marcador.
6. **Instalador:** `install-service.ps1` em `CurStepChanged(ssPostInstall)` com `Exec` + `ResultCode`; falha mostra erro e sai com código diferente de zero.
7. **macOS e Linux:** `execFile` com `timeout: 30_000`; o executor Linux como root lança e registra o erro.
8. **Electron:**
   - `assertTrustedSender` em todos os `ipcMain.handle`;
   - `validateNavigationUrl` com caminho absoluto;
   - "reinstalar serviço" por plataforma;
   - `query-session-end` no Windows.

## 2a. Alternativas para o B2 (matriz)

| | A. Canal cifrado (escolhida) | B. Lean: só tirar `FILE_CREATE_PIPE_INSTANCE` da DACL | C. Cliente nativo que confere o PID do servidor na própria conexão |
|---|---|---|---|
| Fecha o relay | Sim (o relay só vê texto cifrado) | Sim, para usuário comum | Não (o relay é um cliente legítimo do daemon real) |
| Viável hoje | Sim (`node:crypto`) | **Não**: o Node abre o pipe com `GENERIC_WRITE`, que inclui o mesmo bit, e o app perderia a escrita | Exige addon nativo ou helper por conexão (`GetNamedPipeServerProcessId`) |
| Custo | Médio | Pequeno, mas quebra o app | Médio-alto e frágil |

## 3. Restrições

- **Dependências:** nenhuma nova. X25519, Ed25519, HKDF e AES-GCM vêm de `node:crypto`; ACLs por `icacls` e `whoami` com caminho absoluto.
- **Latência:**
  - handshake ≤ 50 ms no p95 por (re)conexão, timeout de 2 s;
  - cifragem por frame menor que 1 ms;
  - nenhum passo novo bloqueia a fila do daemon por mais de 30 s.
- **Concorrência:** só-leitura e `uninstallPending` são lidos dentro da fila serializada.
- **Segredos:** chave privada, chaves de sessão e nonces nunca vão para log.
- **Compatibilidade:**
  - app novo + daemon antigo = `offline` (nunca "ativo" falso);
  - daemon novo + app antigo = funciona por um release.

## 4. Riscos e casos de borda

- **Admin troca `daemon.pub`:** fora do modelo (admin já desliga tudo). A rotação legítima (DATA_DIR apagado) gera alerta de adulteração.
- **Relógio do só-leitura prolongado** (antivírus travando sempre): o daemon segue protegendo com o último estado bom em memória. Em reinício nessa condição, só o fail-closed, com aviso.
- **Contador de frames:** 96 bits, sem risco de estouro; cada reconexão gera chaves novas.
- **Fase 4.2:** handles abertos pela pessoa numa pasta pré-criada não sobrevivem ao rename para quarentena com a pasta nova recriada. Junctions e hardlinks dentro dela ficam na quarentena.

## 5. Rollback

- Cada fase é um PR revertível.
- A fase 3 tem compatibilidade: o daemon novo aceita o app antigo por um release. Reverter o app volta à W21 + PPID (a regressão de segurança é conhecida).

## 6. Ordem e verificação

1. **Fase 1** → PR, CI, reinstalar, teste real: `"ADULT"` e tipos errados pelo pipe.
2. **Fase 2** → PR, CI (unitários de EBUSY/EACCES).
3. **Fase 3 + ADR-0019** → PR, CI com os E2E de relay, impostor e pipe sequestrado, teste real.
4. **Fase 4** → PR, CI + E2E (pasta pré-criada).
5. **Fase 5** → PR.
6. **Pré-release 0.12.0** com o CHANGELOG.

## 7. Fora do escopo (planos ou PRDs próprios)

- **Onboarding (PRD):**
  - conta padrão com a senha de admin guardada pelo Ajudante, e aviso se a conta for admin;
  - reiniciar navegadores;
  - Ajudante digita a senha só no próprio celular.
- **Cadeia de suprimentos e release:**
  - Authenticode e notarização;
  - workflow de release com proveniência/SBOM;
  - actions por SHA;
  - Node fixo;
  - assinatura verificada no atualizador;
  - E2E de upgrade.
- **Domínio dentro do MAC** do token offline.
- **Canal cifrado no macOS** (hoje a permissão do diretório basta).
