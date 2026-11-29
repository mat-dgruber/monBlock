# /review max: sistema todo (Windows e macOS) + "outra pessoa que instalar fica protegida?"

- **Data:** 2026-11-29
- **Base:** `dev` em `021752d`, que inclui os PRs #26, #28, #30 e #31.
- **Modo:** 4 revisores em modo cego, sem histórico da implementação:
  - security-reviewer;
  - silent-failure-hunter;
  - devops-reviewer;
  - desktop-developer.
- **Confirmação:** os 3 bloqueadores foram conferidos por mim, no código ou em teste. Os outros achados vêm dos revisores, com arquivo:linha, mas não reproduzidos.
- **macOS:** não houve acesso a um Mac. A evidência é o CI, verde em `main`, `dev` e na branch (build do `.pkg` + E2E como root no runner do GitHub).

## Resumo executivo

| Severidade | Qtd. | Destaques |
|---|---|---|
| 🔴 BLOQUEADOR | 3 | categoria em MAIÚSCULAS desliga a proteção sem o Ajudante; impostor do pipe (rouba a senha do Ajudante); falha de leitura dos cofres apaga as credenciais |
| 🟡 IMPORTANTE | 18 | tentativas de senha sem limite; token offline aceita `*`; dono da pasta de dados; desligamento limpo do serviço sem alerta; atualizador sem assinatura; Camada 3 que se desliga e não volta; instalador ignora falha |
| 🟢 SUGESTÃO | 10 | chamadas a `reg`/`icacls` sem caminho absoluto; vazamentos de listener; fuses do Electron; timeouts de job no CI |

## 🔴 Bloqueadores (todos confirmados)

▸ **B1. Desligar categorias inteiras sem o Ajudante (usuário comum).**
- A catraca compara as categorias em minúsculas (`src/domain/partner-guard.ts:187-198`).
- O `MUTATE_RULES` grava a lista **como veio** (`src/daemon/monblockd.ts:1452`).
- Quem usa a lista compara de forma exata: `familyDnsFor` (`browser-policy-enforcer.ts`), as categorias do enforcer e o `rule-engine`.
- **Cenário:** qualquer processo da pessoa manda `enabledCategories: ["ADULT"]`. A catraca aprova, e os domínios adultos saem do hosts, das políticas e da Camada 3. O DNS família também desliga. O `/status` do Ajudante continua mostrando a categoria.

↳ FIX: no `MUTATE_RULES`, normalizar (`trim().toLowerCase()`) e filtrar por `KNOWN_CATEGORY_IDS` **antes** da catraca e antes de gravar. Teste: `["ADULT"]` é gravado como `adult` ou dá 403.

▸ **B2. Impostor do Named Pipe no Windows (usuário comum).**
- **Confirmado em teste:** um processo **sem elevação**, com o daemon rodando, criou uma segunda instância servidora de `\\.\pipe\monblockd` (`CreateNamedPipeW` sem `FILE_FLAG_FIRST_PIPE_INSTANCE`).
- **Causa:** a SDDL `(A;;GRGW;;;IU)` (`packaging/windows/pipe-acl.ps1:7`). Para pipes, o `GENERIC_WRITE` inclui `FILE_CREATE_PIPE_INSTANCE`.
- **Por que a W21 não pega:** ela verifica **outra conexão**, não a do app (`pipe-server-check.ps1`, `daemon-client.ts`). O `GET_STATE` nem passa por ela (`daemon-client.ts:78`).
- **Cenários:**
  1. o app cai na instância do impostor e envia a **senha do Ajudante** (desinstalação, token do bot); com a senha, o bypass é total;
  2. com o daemon parado, o impostor responde `temporaryGrants:[{target:'*'}]`, e a vigia para de inspecionar enquanto a bandeja mostra "Proteção ativa".
- **Por que não basta tirar o bit da DACL:** o Node abre o pipe pedindo `GENERIC_WRITE`, que inclui o mesmo bit, e o app perderia a escrita.

↳ FIX (precisa de plano e ADR): autenticar o servidor **na própria conexão** antes de qualquer comando.
- Desafio-resposta: o app manda um nonce, e o daemon responde com uma assinatura Ed25519.
- A chave privada fica no DATA_DIR (só SYSTEM e Administradores); a chave pública fica em `%ProgramFiles%`.
- Sem prova, o app fica `offline` e a vigia segue com as últimas regras conhecidas.

▸ **B3. Falha de leitura dos cofres apaga as credenciais do Ajudante.**
- Num erro de E/S nos 3 cofres, `loadAndReconcile` monta o estado padrão e **não grava** (`src/storage/state-store.ts:395-397`).
- Mas o `runTick` grava esse estado logo depois (`src/daemon/monblockd.ts:528`), e os comandos também gravam.
- **Cenário:** antivírus ou disco travam os cofres por um instante. Somem `partnerCredentials` (senha e HMAC do Ajudante) e as listas, e a proteção volta a só "adult".

↳ FIX: o `ReconcileResult` passa a ter `ioError`/`readOnly`, e `save()` recusa gravar enquanto ele valer (lançar `VaultUnavailableError` para o próximo tick tentar de novo). Teste: EBUSY nos 3 cofres + `tick()` não pode gravar nada.

## 🟡 Importantes

**Segurança (revisor de segurança):**
- **Senha do Ajudante sem limite de tentativas:** `MUTATE_RULES.partnerPassword` fica fora do rate limit (`monblockd.ts:245-250`, confirmado). Dá para tentar 20 a 30 senhas por segundo sem bloqueio.

  ↳ FIX: incluir `partnerPassword` em `carriesPartnerCredential` e em `SECRET_FIELDS`.
- **Token offline e código de recuperação aceitam `target:'*'`** (`monblockd.ts:1524-1527`, `:1586-1589`). Um token dado para um site libera **tudo**, e por até 365 dias no PERMANENT.

  ↳ FIX: domínio dentro do MAC; alvo resolvido pelo pedido salvo; `*` recusado no IPC.
- **Dono da pasta de dados:** se a pessoa cria `C:\ProgramData\monBlock` **antes** de instalar, continua dona dela (`install-service.ps1:38-39`, `entry.ts:129-163`). Com isso lê o `vault.key` e forja o estado.

  ↳ FIX: `icacls /setowner *S-1-5-32-544` + `/reset` na instalação. No boot, aceitar só uma lista fechada (SY e BA) e conferir o dono.
- **Cooldown de emergência sem aviso:** é disparado em silêncio e libera a desinstalação em 72 h sem o Ajudante saber (`monblockd.ts:1618-1640`).

  ↳ FIX: avisar o Ajudante ao iniciar e a cada 24 h.
- **Desligamento limpo sem alerta (admin):** um `sc stop` vira `cleanShutdown` e não gera alerta de inatividade (`entry.ts:428-432`, `monblockd.ts:491-494`). Contra admin, a detecção é a única defesa.

  ↳ FIX: alertar em qualquer intervalo maior que 15 min e diferenciar desligamento do sistema de parada do serviço.
- **Atualizador:** o SHA-256 vem da mesma release, o que garante integridade, mas não autoria. Não há verificação de Authenticode ou codesign, nem fixação da URL (`updater.ts:186-223`, `:271-299`). O asset de checksum pode ser o de outra plataforma.

  ↳ FIX: assinatura verificada ou manifesto Ed25519; URL fixa; só `<instalador>.sha256`.

**Corretude e falhas silenciosas:**
- **A Camada 3 se desliga e não volta.** Depois de 3 falhas na subida do helper, a vigia para até reiniciar (`watcher-loop.ts:43-45`). Probes que estouram o prazo reiniciam o contador e nunca avisam (`windows-foreground-helper.ts`).

  ↳ FIX: tentar de novo com backoff longo e mostrar o estado na bandeja.
- **Vigia no boot com o daemon fora:** usa só as regras padrão (`adult`) e perde as regras da pessoa (`watcher-loop.ts:59-63`).

  ↳ FIX: cache local das últimas regras.
- **Tick e alertas:**
  - um `applyWebRules` que lança aborta o tick sem mandar o alerta (`monblockd.ts:509`);
  - o alerta de drift é marcado como enviado antes do `ok` (`:522-536`);
  - a adulteração dos cofres nunca vira alerta (`state-store` × `monblockd.ts:947`).
- **Desinstalação no Windows:**
  - o `rollbackHostsFromBackup` usa `renameSync` sem o fallback para EPERM (`hosts-enforcer.ts:165`);
  - depois de `restoreSystemCleanState` o watchdog **reimpõe** em 60 s (`monblockd.ts:1748-1763`);
  - o `uninstall.ps1` apaga a si mesmo, deixando a tarefa órfã (`packaging/windows/uninstall.ps1:69`).
- **Backup do hosts:** pode conter o bloco e apaga edições legítimas posteriores (`hosts-enforcer.ts:101-103`, `install-service.ps1:46-48`).

  ↳ FIX: remover só o bloco pelos marcadores e usar o backup como último recurso.
- **macOS e Linux:** `execFile` sem timeout dentro da fila do daemon (`platform-enforcer.ts:223`, `linux-platform-enforcer.ts:66`). Um comando travado congela o daemon.
- **IPC do app Electron:** os handlers não conferem `senderFrame`, e `validateNavigationUrl` aceita qualquer `file://…/renderer/index.html` e `127.0.0.1:49152` (`main.ts:141-164`, `:402-663`).

**Empacotamento, CI e desktop:**
- **O instalador ignora o código de saída** do `install-service.ps1` (`monblock.iss:51-53`). Com `Uninstallable=no`, uma falha deixa a pessoa sem proteção e sem desinstalador.
- **No Windows, o botão de recuperação abre um `.pkg` do macOS** (`main.ts:436-439`).
- **No logoff ou desligamento do Windows**, o `close` é cancelado (`main.ts:274-276`, `:684-688`).
- **Release e cadeia de suprimentos:**
  - não há workflow de release;
  - não há assinatura: Authenticode no Windows, notarização no macOS, e o `monblockd.exe` perde a do `node.exe`;
  - actions fixadas por tag e não por SHA;
  - `node-version: lts/*`, que é o runtime do daemon SYSTEM.
- **Lacunas do E2E no Windows:**
  - sem impostor com o serviço rodando;
  - sem os testes negativos de usuário comum;
  - a desinstalação não passa pelo `UNINSTALL_AUTHORIZED`;
  - sem teste de upgrade.

## 🟢 Sugestões (resumo)

- `reg`, `icacls` e `powershell` chamados pelo nome no processo SYSTEM: usar caminho absoluto.
- `CHECK_PAIRING_STATUS` devolve o `chatId` completo.
- `ruleLabel` vem do cliente.
- Enter do A1 com `SendInput` global (janela residual já registrada no ADR-0018).
- `execFileSync` no tick e na thread principal.
- Vazamentos de listener e de `setInterval`.
- Sem Electron Fuses.
- `timeout-minutes` nos jobs do CI.
- `postject` via `npx`.
- O watcher do macOS cobre só o usuário do console.

## O que está bem

- **Electron:** isolamento completo (`nodeIntegration:false`, `contextIsolation`, `sandbox`), CSP estrita, janelas novas negadas, `openExternal` só com URLs fixas.
- **Daemon:**
  - trata a UI como não confiável;
  - a catraca vale **mesmo antes do pareamento** (nada afrouxa sem o Ajudante);
  - fila serializada, scrypt, comparação em tempo constante, cofres AES-256-GCM + HMAC.
- **Página de bloqueio:** exige token e `Host` de loopback.
- **Helper e Camada 3 (A1):** script constante, só dois comandos, URL validada em TS e em PS, URL das abas nunca em log.
- **CI:** downloads do Inno e do WinSW com SHA-256 conferido; `GITHUB_TOKEN` só leitura; E2E do macOS como root completo.

## Pergunta: "se outra pessoa instalar, ela já fica com todas as proteções?"

### O que vem automático com o instalador (sem nenhum passo manual)

Isso está no código e no instalador, não no que fiz à mão nos testes:

- **Serviço `monblockd` como SYSTEM:** início automático e reinício em falha.
- **Pasta de dados** só para SYSTEM e Administradores, e backup do hosts.
- **Camada 1:** hosts com os 6.452 domínios da categoria Adulto.
- **Camada 2:** políticas em Chrome, Edge, Brave, Chromium, Vivaldi, Dia, Arc e Firefox, com anônimo bloqueado.
- **DNS família (Cloudflare):** com a categoria Adulto, que já vem ligada. Também força o SafeSearch do Google.
- **Camada 3:**
  - vigia de abas com a URL real;
  - mesma aba no Chrome, no Edge e no Brave;
  - tarefa que reabre o app no logon e a cada 5 min.
- **Catraca:** nada pode ser afrouxado sem o Ajudante, nem antes do pareamento.
- **Desinstalação:** só pelo fluxo autorizado, sem entrada em "Aplicativos".

O que fiz à mão durante esta sessão foi **só para testar**, e foi desfeito: políticas temporárias, regras de firewall, scripts de spike. As correções que vieram desses testes estão no instalador: chaves do Dia/Arc, tarefa de vigília, DNS família, mesma aba.

### O que ainda depende da pessoa ou do produto (lacunas)

1. **Conta de administrador. É a maior lacuna.** Quem é administrador do PC consegue parar o serviço, apagar as políticas e editar o hosts, como eu mesmo fiz para testar. No Windows doméstico a conta da pessoa costuma ser administradora (nesta máquina, `mathe` é). O produto **não orienta** isso.
   - **Recomendação:** a pessoa usa uma **conta padrão**, e a senha de uma conta administradora separada fica com o Ajudante. Isso deveria estar no onboarding.
2. **Os 3 bloqueadores acima** valem para qualquer instalação até serem corrigidos. O B1 e o B2 são exploráveis por usuário comum.
3. **Parear o Ajudante.** Sem pareamento não há alertas de adulteração ou inatividade, e desinstalar exige o cooldown de 72 h.
4. **Navegadores abertos na hora da instalação.** O Dia e o Firefox só aplicam política nova depois de reiniciar, e o app não avisa.
5. **SmartScreen:** o instalador não é assinado, e o Windows avisa ao executar.
6. **macOS:** aprovar o perfil dos navegadores é um passo manual, e só o usuário do console recebe a Camada 3.
7. **Navegadores fora da lista** (portáteis, Tor, Opera) não têm a política. O DNS família e o hosts ainda valem para os que usam o DNS do sistema; o Tor não usa.

## Próximo passo sugerido

Um plano de correção em ordem:

1. B1 (pequeno, com teste);
2. B3 (pequeno, com teste);
3. B2 (desafio-resposta, com ADR);
4. em seguida, os importantes de segurança (rate limit, `*`, dono da pasta, alertas) e a orientação da conta padrão no onboarding.
