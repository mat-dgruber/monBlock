# Plano: página de bloqueio na mesma aba + detecção imediata (Camada 3 no Windows)

- **Data:** 2026-11-29
- **Status:**
  - v1 APROVADO em 2026-11-29 (spikes);
  - portão decidido pelo usuário: **caminho A1** (relatório `2026-11-29-spikes-mesma-aba.md`);
  - **v2 (seção 10) APROVADA** em 2026-11-29 (/plan-criticize: 5/100).
- **Origem:**
  - pedido do usuário: "a página de bloqueio na mesma aba, assim sai o conteúdo da aba com site bloqueado";
  - item adiado do plano `2026-11-29-dns-familia-palavras-chave.md` (fases C/D da v1, cortadas pelo goldfish-critic).
- **Branch:** `feat/camada3-mesma-aba`, criada de `dev`.

## 1. Problema

Hoje, no Windows, a vigia de abas (Camada 3) tem três limitações.

1. **A página de bloqueio abre em aba nova** (`shell.openExternal`, W11a):
   - a aba bloqueada continua aberta atrás;
   - fechar a página de bloqueio mostra o conteúdo de novo até o próximo ciclo (≤ 3 s + 1,5 s).
2. **Ela só vê o título da janela, sem URL.**
   - No Dia, o título vem sem domínio e cortado em ~35 caracteres.
   - Domínios só são avaliados se aparecerem no título; o resto depende de palavra-chave.
3. **Ela consulta a cada 1,5 s** (até 5 s com carga): a reação leva de 1,5 a 4,5 s.

O DNS família (ADR-0017) já impede que sites adultos **carreguem** nos navegadores com política. O que sobra para esta entrega:

- conteúdo bloqueado só por palavra-chave ou por regra do usuário (apostas, redes sociais etc.), que o DNS não cobre;
- a aba original que fica aberta;
- o tempo de reação.

## 2. Objetivo e critérios de aceite (BDD)

- **Dado** uma aba bloqueada pela vigia no navegador padrão, **quando** ela age, **então** a página de bloqueio substitui o conteúdo **na mesma aba**. Não sobra aba com o conteúdo.
- **Dado** que a mesma aba não é possível com segurança (navegador sem suporte, foco mudou, pessoa digitando, navegador elevado), **então** cai no comportamento atual (aba nova + cooldown de 3 s). Nunca envia teclas ou texto para outro processo.
- **Dado** um título que passa a ser bloqueado, **então** a vigia reage em ≤ 300 ms (evento) e, no pior caso, em ≤ 1,5 s (consulta periódica).
- **Dado** o helper ocioso (nenhuma troca de janela/título), **então** o uso de CPU não aumenta em relação a hoje (~0,4% de um núcleo).
- **Dado** que a vigia leu a URL real da aba, **então** domínios bloqueados são pegos mesmo sem aparecer no título. A URL nunca vai para log, só o domínio na auditoria `layer3.block`.

## 3. Alternativas (matriz)

| | A. UI Automation + teclas (helper) | B. Extensão gerenciada por política | C. Só aba nova + fechar com Ctrl+W |
|---|---|---|---|
| Mesma aba | Sim (UIA `SetValue` + Enter, ou `Ctrl+L`/URL/Enter por `SendInput`) | Sim (`chrome.tabs.update`, sem teclas) | Não: fecha a aba ruim e abre outra |
| URL real | Sim, se o navegador expõe a barra por UIA | Sim, em todas as abas | Não |
| Detecção imediata | Precisa do hook de eventos no helper | Nativa (`tabs.onUpdated`) | Precisa do hook |
| Riscos | Injeção de teclas (TOCTOU, foco, digitação da pessoa, UIPI); UIA liga a acessibilidade do Chromium (CPU/RAM no navegador); frágil entre versões | Instalação forçada (`ExtensionInstallForcelist`) **fora de domínio AD** só aceita extensões da **Chrome Web Store** → publicar na loja (revisão, conta de desenvolvedor); Firefox à parte; a pessoa vê a extensão (não remove: é forçada) | Ctrl+W fecha a aba errada se o foco mudar; não resolve URL nem tempo |
| Esforço | Médio-alto | Alto (extensão + loja + mensagens com o app) | Baixo |

**Escolha:** decidir **depois dos spikes** (seção 4), com o usuário. Recomendação provisória: **B**, se o S3 provar que o Dia e o Edge aceitam extensão forçada da Web Store fora de domínio. É o único caminho sem injeção de teclas e com a URL real. **A** fica como alternativa se a loja for inviável. **C** está descartada: piora a segurança (Ctrl+W no foco errado) sem ganho real.

## 4. Spikes (antes de codar; cada um com relatório em `docs/ai/reports/`)

### S2. UI Automation no helper (alternativa A)

Feito num `.ps1` de spike, sem mexer no produto.

1. Achar a barra de endereço da janela em primeiro plano (`ControlType.Edit` com `ValuePattern`) em Dia, Chrome e Edge. Medir:
   - tempo da 1ª busca e das seguintes;
   - se o Dia expõe a barra.
2. Ler a URL (`ValuePattern.Value`): vem completa, com esquema?
3. `SetValue(url)` + Enter e, separado, `Ctrl+L` + digitação com `KEYEVENTF_UNICODE` + Enter:
   - navega na mesma aba?
   - no Dia, o `Ctrl+L` vai para a barra ou para a paleta de comandos?
4. CPU/RAM do navegador antes e depois de o cliente UIA se conectar (modo de acessibilidade do Chromium).

**Go:** Dia, Chrome e Edge leem a URL e navegam na mesma aba; a busca leva ≤ 300 ms depois da 1ª; o custo no navegador fica ≤ +5% de CPU ociosa.

### S3. Extensão forçada por política (alternativa B)

1. Com uma extensão pública da Web Store em `ExtensionInstallForcelist`, nas chaves `Google\Chrome`, `Microsoft\Edge` e `TheBrowserCompany\Dia`:
   - ela é instalada e fica impossível de remover nesta máquina (fora de domínio AD)?
   - O Edge aceita extensão da Chrome Web Store por política ou só da loja dele?
2. Uma extensão local (`update_url` própria) é recusada fora de domínio? Esperado: sim, e isso confirma que é preciso publicar na loja.
3. Canal app ↔ extensão: Native Messaging (manifesto registrado em HKLM), ou a extensão consultando `127.0.0.1:49152` (o servidor da página de bloqueio já existe).

**Go:** o Dia e o Chrome instalam à força a extensão da Web Store, e o Edge instala a da loja dele. Custo da publicação estimado e aceito pelo usuário.

### S4. Eventos de janela no helper (para A ou C)

Só se a escolha for A:

- thread C# (`Add-Type`) com laço de mensagens próprio;
- `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` + `EVENT_OBJECT_NAMECHANGE` filtrado para `OBJID_WINDOW` da janela em primeiro plano, `WINEVENT_OUTOFCONTEXT`;
- escrita no stdout com lock.

Medir:

- latência título → linha no stdout;
- CPU ociosa e com o YouTube aberto (rajadas de NAMECHANGE).

**Go:** p95 ≤ 100 ms e CPU ociosa sem aumento mensurável.

### Portão de decisão

Relatório dos spikes → escolha com o usuário: B, A ou nenhuma (fica como está, com DNS família + aba nova).

## 5. Fases de implementação (rascunho por caminho; detalhadas no v2 do plano depois do portão)

### Caminho B (extensão)

1. **Extensão MV3 `monblock-guard`:**
   - `tabs.onUpdated`/`webNavigation.onCommitted` → consulta a decisão ao app;
   - bloqueada → `chrome.tabs.update(tabId, {url: página de bloqueio})`.
2. **Canal:**
   - Native Messaging com host instalado pelo Setup (manifesto em HKLM, executável em `%ProgramFiles%`);
   - o host fala com o app/daemon pelo pipe existente (W21: confere o servidor);
   - zero regra no código da extensão: a decisão é do daemon.
3. **Política:**
   - `ExtensionInstallForcelist` nas chaves Chromium (modelo `buildManagedRegistry`, com drift e limpeza);
   - `ExtensionSettings` bloqueando a desativação.
4. **Vigia por título:** continua como reserva (extensão ausente ou desativada vira drift).
5. **Publicação na Web Store** e na loja do Edge; CI empacota a extensão.

### Caminho A (UIA + teclas)

1. **Protocolo do helper multiplexado:**
   - toda linha com `type` (`probe`/`event`/`navigate`);
   - o `ForegroundHelper` roteia eventos para um `onEvent` sem quebrar o `probe()` pendente.
2. **Leitura da URL:**
   - `probe` devolve `url` quando a UIA acha a barra;
   - URL só em memória no app, nunca em log;
   - a avaliação usa `evaluateUrlAndTitle` com URL.
3. **`navigate <hwnd> <url>`, validado no lado PowerShell:**
   - prefixo `http://127.0.0.1:49152/blocked?`, tamanho ≤ 2 KB;
   - `hwnd` igual ao último reportado e ainda em primeiro plano;
   - processo na lista de navegadores;
   - sem entrada do usuário nos últimos 300 ms (`GetLastInputInfo`);
   - navegador não elevado (senão o UIPI falha em silêncio: detectar e cair no `openExternal`).
4. **Eventos:**
   - o `startBrowserWatcherLoop` ganha um `trigger()` com agrupamento de 100 ms;
   - continua uma consulta ao daemon por ciclo (sem cache de regras: a garantia de grant vencido não valer se mantém);
   - a consulta periódica de 1,5 s fica como reserva.

### Comum

- Testes unitários: protocolo, validação, roteamento de eventos, regras de fallback.
- Teste real no Dia, Chrome e Edge.
- E2E no CI onde for possível.
- ADR para o caminho escolhido.
- CHANGELOG.

## 6. Restrições

- **Zero PII em log:** a URL lida nunca vai para log nem telemetria.
- **Nenhuma tecla ou texto** para processo fora da lista de navegadores, nem com o foco mudado.
- **Usuário comum não desfaz:**
  - extensão forçada por política HKLM;
  - helper e host em `%ProgramFiles%` (ACL de admin).
- **Sem dependência nova de runtime no app.** A extensão é um artefato separado.

## 7. Casos de borda

- **Foco muda entre detectar e agir:** a navegação é abortada e cai no `openExternal`. Coberto por teste no caminho A; no B não há foco envolvido.
- **Pessoa digitando na barra de endereço:** A aborta pelo `GetLastInputInfo`; B não interfere.
- **Navegador elevado ("executar como administrador"):** A detecta a falha do UIPI e usa o fallback; B funciona igual.
- **Extensão desativada pela pessoa (B):** `ExtensionSettings` impede; se mesmo assim estiver ausente, vira drift e a vigia por título segue valendo.
- **Navegador sem suporte (Firefox, Opera):** continua o comportamento atual.
- **Página de bloqueio na mesma aba e "voltar" do navegador:** a página de bloqueio já evita `history.back()`. No B, a extensão vê a navegação de volta e bloqueia de novo.
- **Rajadas de eventos (vídeo trocando o título):** agrupamento de 100 ms + guarda de concorrência do loop.

## 8. Rollback

- Cada fase é um commit revertível.
- **B:** remover a extensão do `ExtensionInstallForcelist` (o daemon regrava a política) e voltar à vigia por título.
- **A:** a navegação na mesma aba fica atrás de um interruptor no app (padrão ligado só depois do teste real). Desligado = `openExternal`, como hoje.

## 9. Fora do escopo

- Firefox (WebExtension própria e política diferente): fica para depois do caminho escolhido.
- macOS e Linux: a Camada 3 do macOS já navega na mesma aba por AppleScript.
- Assinatura Authenticode do instalador.

---

## 10. v2: caminho A1 (UI Automation, sem digitar texto)

Escolha do usuário no portão (2026-11-29). O A1 faz três coisas:

1. lê a **URL real** por UIA em todos os navegadores Chromium;
2. troca a página **na mesma aba** onde a barra aceita `SetValue`: Chrome, Edge e Brave;
3. no Dia (barra sem `ValuePattern`) e em qualquer falha, mantém a **aba nova** (`openExternal`) com o cooldown de 3 s.

Sem detecção por evento (S4): a consulta de 1,5 s continua. Isso é YAGNI até haver evidência de que o atraso importa.

### 10.1 Correção honesta sobre "sem teclas"

O `ValuePattern.SetValue` **escreve** o endereço na barra, mas **não navega**: no S2 a navegação veio de **um Enter** enviado depois.

O A1 não digita texto (o `SetValue` não passa pelo teclado), mas **envia uma única tecla Enter**, só se todas as travas abaixo passarem, conferidas no próprio helper, imediatamente antes:

- a janela em primeiro plano é o mesmo `hwnd` da detecção, e o processo é `chrome`, `msedge` ou `brave`;
- o elemento com foco (`AutomationElement.FocusedElement`) é a própria barra em que o `SetValue` foi feito, e o valor dela é exatamente a URL de bloqueio;
- nenhuma entrada do usuário (teclado ou mouse) nos últimos 300 ms (`GetLastInputInfo`);
- o processo do navegador não está elevado. Com UIPI o `SendInput` falharia em silêncio; detectar e cair no `openExternal`.

O Enter sai por `SendInput` (uma tecla, `VK_RETURN`). Se qualquer trava falhar, nada é enviado e vale a aba nova.

**Janela residual:** o foco pode mudar entre a última conferência e o `SendInput` (microssegundos). O pior caso é um Enter na barra de outro navegador Chromium da lista, ou em outro app. Esse risco é aceito no A1. A alternativa sem nenhuma tecla é o caminho B.

### 10.2 Implementação (TDD, um commit por passo)

0. **Pré-requisito: custo da acessibilidade** (pendência do S2).
   - Medir CPU e memória do Chrome e do Dia ociosos, com perfil estável, por 60 s sem cliente UIA e 60 s com uma leitura a cada 1,5 s.
   - **Go:** ≤ +5% de CPU de um núcleo e ≤ +15% de memória.
   - **No-go:** ler a URL só quando o título da janela muda (o helper já tem o título), e não a cada consulta. Se nem isso couber, o A1 para e volto com os números.
   - Também conferir se Chrome, Edge e Brave expõem a URL completa (com esquema) pelo `Document`, como o Dia. Se sim, a leitura usa o `Document` em todos: o texto da barra pode ser o que a pessoa está digitando, não a URL.
1. **Helper (`windows-foreground-helper.ts`, script PowerShell constante).**
   - `probe` devolve `{proc, title, hwnd, url?}`.
   - `url` vem do `Document` (ou da barra, conforme o passo 0), com timeout interno de 300 ms. Passou disso, sai sem URL e a avaliação segue pelo título.
   - A URL só existe em memória no app: nunca em log, telemetria ou arquivo.
2. **Comando `navigate`.**
   - Formato `navigate <hwnd> <url>`, com uma resposta `{"ok":true|false,"why":...}`; o protocolo continua um pedido → uma resposta, sem multiplexar.
   - Validação **no PowerShell**:
     - URL começa com `http://127.0.0.1:49152/blocked?`, sem `"`, CR ou LF, ≤ 2048 caracteres;
     - `hwnd` igual ao último `probe`;
     - as travas da seção 10.1.
   - Ação: `SetFocus` + `SetValue` + conferências + Enter. Depois, 1 s esperando o `Document` virar a página de bloqueio.
     - Confirmou: `ok: true`.
     - Não confirmou: `ok: false`. O app cai no `openExternal`.
3. **Adaptador e vigia.**
   - `WindowsBrowserTabAdapter` passa a devolver a `url` e ganha `redirectActiveTab` em dois passos: `navigate` para chrome, msedge e brave; `openExternal` para os demais ou em falha.
   - O `WindowsBrowserWatcher` avalia pela URL quando ela vem (regras de domínio, categorias, allowlist e grants por domínio), e pelo título quando não vem.
   - A chave do cooldown e o limite por navegador padrão continuam como estão.
4. **Interruptor:** opção `sameTab` no adaptador, ligada por padrão depois do teste real. Desligada = só `openExternal`.
5. **Testes.**
   - Unitários:
     - protocolo do helper (`probe` com `url`, `navigate` aceito ou recusado);
     - o adaptador escolhe `navigate` ou `openExternal` por navegador e por falha;
     - a vigia avalia pela URL quando ela vem;
     - a URL nunca aparece no log de auditoria.
   - Teste real nesta máquina:
     - Chrome, Edge e Brave: domínio bloqueado → página de bloqueio na mesma aba; nenhuma aba extra; fechar = sai do site;
     - Dia: aba nova, como hoje;
     - domínio fora do título (ex.: uma busca que só bloqueia pela URL) passa a ser pego;
     - digitando na barra durante a detecção: não envia o Enter e cai na aba nova.

### 10.3 Critérios de aceite do A1 (substituem os da seção 2 para este caminho)

- **Dado** um domínio bloqueado aberto no Chrome, no Edge ou no Brave (navegador padrão ou não), **então** a página de bloqueio aparece **na mesma aba**, em ≤ 1,5 s + 1 s, e não sobra aba com o conteúdo.
- **Dado** o Dia, **então** continua a aba nova com cooldown de 3 s (comportamento atual).
- **Dado** um domínio bloqueado que **não aparece no título**, **então** a vigia o pega pela URL lida por UIA (Chrome, Edge, Brave e Dia).
- **Dado** qualquer trava da seção 10.1 falhando, **então** nenhuma tecla é enviada e vale a aba nova.
- **Dado** o log de auditoria, **então** ele contém só navegador e regra/domínio, nunca a URL.

### 10.4 Rollback

- Cada passo é um commit revertível.
- `sameTab=false` volta ao `openExternal`.
- Sem a leitura da URL (timeout ou erro), a vigia avalia pelo título, como hoje.
