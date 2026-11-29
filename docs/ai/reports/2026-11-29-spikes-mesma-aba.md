# Spikes S2 e S3: página de bloqueio na mesma aba (Camada 3 no Windows)

- **Data:** 2026-11-29
- **Plano:** `docs/ai/plans/2026-11-29-camada3-mesma-aba-eventos.md` (aprovado)
- **Máquina:** Windows 11 Pro, fora de domínio AD.
- **Navegadores:** Dia 1.7.4.2 (padrão), Chrome, Edge, Brave e Firefox.
- **Escopo:** scripts de spike no scratchpad. Nenhum código do produto mudou.

## S3: extensão forçada por política (`ExtensionInstallForcelist`)

**Método:**

- extensão pública e inofensiva: uBlock Origin Lite;
- política em `Google\Chrome`, `Microsoft\Edge` e `TheBrowserCompany\Dia`;
- cada navegador aberto com perfil descartável, conferindo se a pasta da extensão aparece no perfil sem ninguém pedir.

| Navegador | Extensão da **Chrome Web Store** | Extensão da **Edge Add-ons** |
|---|---|---|
| Chrome | ✅ instalada em 13 s | — |
| Dia | ✅ instalada em 11 s | — |
| Edge | ❌ não instalou em 90 s | ✅ instalada em 12 s |

**Observações:**

- **O Dia aplicou a política com o navegador aberto,** sem reiniciar: a extensão entrou no perfil real do usuário durante o teste.
  - Ao remover a política, ela **não saiu** em 2 minutos; o Dia só remove ao reiniciar.
  - Pendência: conferir após o próximo reinício do Dia. Se sobrar, remover pela tela de extensões; ela deixa de ser gerenciada.
- **Fora de domínio, o Edge só aceita a loja dele.** O caminho B exige publicar a extensão em **duas lojas**:
  - Chrome Web Store: Chrome, Dia, Brave e outros Chromium;
  - Microsoft Edge Add-ons.
- **Não testado:**
  - extensão de `update_url` própria (a restrição fora de domínio é documentada pelo Google);
  - Brave;
  - impossibilidade de remover/desativar. A extensão forçada é gerenciada por desenho; falta conferir na UI de cada navegador.
- **Limpeza:** chaves `ExtensionInstallForcelist` removidas das 3 raízes (conferido com `reg query`).

## S2: UI Automation (ler a URL e navegar na mesma aba)

### Leitura da URL (só leitura; impresso só esquema + host)

| Navegador | Onde está a URL | Tempo por busca |
|---|---|---|
| Chrome | barra de endereço (`Edit` com `ValuePattern`, nome "Barra de endereço e de pesquisa") | 6–9 ms |
| Edge | barra de endereço ("Barra de pesquisa e endereços") | 20–22 ms |
| Brave | barra de endereço | 10–13 ms |
| Dia | **não** na barra (o "Search or ask anything..." não tem `ValuePattern`); vem do elemento da página (`Document`, `ValuePattern` = URL completa) | 36 ms |

**Conclusão:** a URL real é legível nos 4 navegadores Chromium em ≤ 36 ms. A Camada 3 no Windows deixaria de depender só do título.

### Navegar na mesma aba (página neutra `iana.org/help/example-domains`)

| Navegador | Método | Resultado | Tempo de envio |
|---|---|---|---|
| Chrome | UIA `SetValue` + Enter | ✅ mesma aba | 79 ms |
| Edge | UIA `SetValue` + Enter | ✅ mesma aba | 73 ms |
| Brave | UIA `SetValue` + Enter | ✅ mesma aba | 69 ms |
| Dia | UIA | ❌ a barra do Dia não aceita `SetValue` | — |
| Dia | `Ctrl+L` + texto + Enter (`SendKeys`) | ✅ mesma aba (o `Ctrl+L` foca a barra no Dia) | 1,7 s (`SendKeys` lento; `SendInput` com `KEYEVENTF_UNICODE` tende a ser muito mais rápido) |

### Custo da acessibilidade no navegador

**Inconclusivo.** O conjunto de processos do Chrome mudou entre as amostras (ainda carregando, depois encerrando), e a CPU deu valores incoerentes. Refazer com o navegador estabilizado e janelas mais longas antes de implementar o caminho A.

### Passo 0 do A1 (2026-11-29): custo marginal da leitura e origem da URL

- **Medição válida no Dia** (aberto havia ~1h40; 33 processos estáveis; CPU somada só dos processos vivos no início e no fim de cada fase):

  | Fase | CPU (% de 1 núcleo) | Memória |
  |---|---|---|
  | 60 s sem leitura | 6,24% | 5.142 MB |
  | 60 s lendo a URL do `Document` a cada 1,5 s | **3,40%** | 5.130 MB |
  | 60 s sem leitura | 1,84% | 5.133 MB |

  - 40/40 leituras com URL; p50 18 ms, p95 26 ms.
  - O custo marginal fica dentro da variação natural do navegador. **GO** (critério: ≤ +5% de um núcleo e ≤ +15% de memória).
  - O custo único de **ligar** a acessibilidade não foi isolado: o Dia já tinha recebido um cliente UIA nos testes anteriores. Os números acima são o estado de regime depois do A1.
- **Medições descartadas:**
  - perfis descartáveis de Chrome/Edge/Brave (processos que encerram ou trocam no meio da amostra);
  - a 1ª rodada no Dia (bug do script: `Cpu - $c0` chamava a função com "-" como argumento).
- **Origem da URL:**
  - Chrome: o `Document` traz `https://example.org` (com esquema).
  - Edge: a primeira janela do processo era um diálogo de sincronização (`edge://…`); a barra trazia `https://example.org`.
  - Brave: 0 `Document` na 1ª consulta (é ela que liga a acessibilidade); a barra trazia `example.org`, sem esquema.
  - **Regra do helper:** `Document` primeiro (só `http(s)://`); senão, a barra, **apenas se ela não tiver o foco**, porque o texto pode ser o que a pessoa digita. Sem esquema, vale `https://`.

### Resultado da implementação do A1 (2026-11-29)

- **Helper real no Chrome:** `probe` de 12 a 14 ms já com a URL; `navigate` `ok` em 210 ms, página de bloqueio na mesma janela.
- **Teste real do usuário:**
  - 1ª rodada: Dia ok (aba nova); Brave "bloqueado, sem a tela".
  - **Causa 1** (reproduzida: 4 aberturas no minuto, a 4ª ficava na página de erro): o limite de 3 por minuto contava as trocas na mesma aba. Corrigido; o limite conta só abas novas.
  - **Causa 2** (cópia da vigia com log, sem URL): `navigate` recusado por `user-input` logo depois do Enter da pessoa, e o app abria na hora a aba nova, que ia para o navegador padrão (Dia). Corrigido: recusa passageira tenta de novo no próximo ciclo; aba nova só na 3ª seguida ou em recusa definitiva.
  - 2ª rodada: **funcionou no Brave, no Chrome e no Edge** (várias aberturas seguidas), e o Dia segue com aba nova.

### S4 (eventos de janela)

Não executado: só é necessário no caminho A, decidido no portão abaixo.

## Portão de decisão

| | Caminho A (UIA + teclas, no helper) | Caminho B (extensão forçada) |
|---|---|---|
| Mesma aba | Chrome/Edge/Brave por UIA (~70 ms, sem teclas); **Dia só por teclas** (`Ctrl+L` + texto + Enter), com os riscos de foco e digitação do plano | Todos (`chrome.tabs.update`), sem teclas |
| URL real | Sim nos 4 (Dia pelo `Document`) | Sim, em todas as abas |
| Reação | Precisa do S4 (eventos) | Imediata (`tabs.onUpdated`) |
| Dependências externas | Nenhuma | Publicar em 2 lojas (Chrome Web Store: taxa única de cadastro de desenvolvedor e revisão; Edge Add-ons: revisão) e manter as versões em dia |
| Pendências | Medir o custo da acessibilidade; S4; validação do lado PowerShell | Native Messaging; conferir que não dá para desativar; Brave |

**Leitura técnica:**

- **B** é o caminho mais limpo e robusto (sem injeção de teclas, imediato, URL de todas as abas), mas depende das lojas.
- **A** funciona hoje sem nada externo e já dá a URL real. No Dia, porém, a mesma aba só sai por teclas.
- **Opção intermediária (A1):** ler a URL por UIA em todos os navegadores e navegar na mesma aba só onde a UIA escreve (Chrome/Edge/Brave). No Dia continua a aba nova com cooldown de 3 s, sem teclas.
