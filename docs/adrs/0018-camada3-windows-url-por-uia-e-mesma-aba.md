<!--
================================================================================
LOG DE MANUTENÇÃO DE DOCUMENTAÇÃO
--------------------------------------------------------------------------------
Data       | Autor          | Descrição
--------------------------------------------------------------------------------
2026-11-29 | Matheus Diniz  | Criação da ADR 0018: Camada 3 no Windows com URL por UI Automation e mesma aba.
================================================================================
-->

# ADR 0018: Camada 3 no Windows lê a URL por UI Automation e põe a página de bloqueio na mesma aba (caminho A1)

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | **Implementada** (2026-11-29) |
| **Decisores** | Matheus Diniz |
| **Tags** | `layer3`, `windows`, `ui-automation`, `security` |
| **Impacto Sistêmico** | Médio (helper da vigia, adaptador e vigia de abas do Windows) |
| **ADRs Relacionadas** | Estende ADR-0016 (helper persistente W8, W11a) e ADR-0017 |

## Contexto

Até a 0.11.0, a vigia de abas no Windows tinha três limitações:

1. **Só lia o título da janela.** No Dia ele vem sem domínio e cortado.
2. **Abria a página de bloqueio em aba nova** (`shell.openExternal`), deixando a aba bloqueada atrás.
3. **A aba nova abria no navegador padrão**, que pode ser outro (ex.: Dia) e ficar fora da vista.

Os spikes S2 e S3 (`docs/ai/reports/2026-11-29-spikes-mesma-aba.md`) compararam UI Automation e extensão forçada por política. O usuário escolheu o **caminho A1** no portão de decisão:

- sem extensão em loja;
- sem digitar texto;
- mesma aba onde a UI Automation consegue escrever na barra.

## Decisão

- **Leitura da URL.** O helper persistente (PowerShell) lê a URL da aba ativa por UI Automation em cada `probe`, nos navegadores Chromium da lista.
  - Fonte: o `Document` da página primeiro; senão, a barra de endereço **só sem foco**, porque com foco ela traz o que a pessoa digita.
  - A URL vai do helper ao app pelo stdout local e fica só em memória: nunca em log nem em telemetria.
- **Mesma aba** (`navigate <hwnd> <url>`), só Chrome, Edge e Brave (a barra do Dia não tem `ValuePattern`):
  - escreve a URL da página de bloqueio na barra (`ValuePattern.SetValue`) e envia **uma tecla Enter** (`SendInput`);
  - a navegação é confirmada pela URL do `Document`.
- **Travas, validadas no app e de novo no PowerShell:**
  - só a URL `http://127.0.0.1:49152/blocked?…` (sem espaços nem aspas, ≤ 2048);
  - mesma janela do último `probe` e ainda em primeiro plano;
  - processo `chrome`, `msedge` ou `brave`;
  - nenhuma entrada da pessoa nos últimos 300 ms;
  - foco na própria barra, com a URL escrita.
  - Falhou: restaura o valor original e não envia nada.
- **Recusas:**
  - passageiras (digitação recente, foco, barra ainda não montada, não confirmada): o próximo ciclo tenta a mesma aba;
  - na 3ª seguida, ou em recusa definitiva (sem UIA, navegador fora da lista, helper indisponível): aba nova (`openExternal`).
- **Limite de 3 por minuto:** conta só **abas novas** em navegador diferente do padrão. A troca na mesma aba nunca causa enxurrada.

### Alternativas consideradas

| Alternativa | Por que não |
| :--- | :--- |
| B: extensão forçada (`ExtensionInstallForcelist`) | Fora de domínio exige publicar na Chrome Web Store e na Edge Add-ons (o Edge só aceita a própria loja). Escolha do usuário: sem loja por ora. |
| A: UIA + teclas também no Dia (`Ctrl+L` + texto + Enter) | Digitar texto inteiro amplia os riscos de foco e digitação; o Dia fica com aba nova. |
| Eventos de janela (`SetWinEventHook`) | Exige thread com laço de mensagens no helper; sem evidência de que a consulta de 1,5 s atrapalha. |

## Consequências

- **Positivas:**
  - domínio fora do título passa a ser pego nos 4 Chromium;
  - no Chrome, no Edge e no Brave, fechar a página de bloqueio não devolve o site, porque a aba já é a página;
  - nenhuma aba some para dentro de outro navegador.
- **Risco aceito:** a janela residual entre a última trava e o `SendInput` (microssegundos). No pior caso, um Enter cai em outro lugar.
- **Custo:** leitura da URL p50 18 ms / p95 26 ms; custo marginal dentro da variação do navegador (passo 0).
  - O custo único de ligar a acessibilidade do Chromium não foi isolado.
- **Validação real (2026-11-29, Windows 11):**
  - Chrome, Edge e Brave: página de bloqueio na mesma aba, inclusive repetindo várias vezes no mesmo minuto;
  - Dia: aba nova.
  - Dois bugs achados no teste do Brave foram corrigidos antes do merge: limite contando a mesma aba, e recusa por digitação abrindo aba no Dia.
- **Interruptor:** `sameTab` no `WindowsBrowserTabAdapter` (padrão ligado). Desligado = só aba nova.
