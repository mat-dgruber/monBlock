<!--
================================================================================
LOG DE MANUTENÇÃO DE DOCUMENTAÇÃO
--------------------------------------------------------------------------------
Data       | Autor          | Descrição
--------------------------------------------------------------------------------
2026-11-29 | Matheus Diniz  | Criação da ADR 0017: DNS família (Cloudflare for Families) por política nos navegadores.
================================================================================
-->

# ADR 0017: DNS família (Cloudflare for Families) imposto por política nos navegadores quando a categoria Adulto está ativa

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | **Implementada** (2026-11-29) |
| **Decisores** | Matheus Diniz |
| **Tags** | `security`, `browser-policy`, `dns`, `privacy` |
| **Impacto Sistêmico** | Médio (políticas de navegador em Windows, macOS e Linux; desinstaladores) |
| **ADRs Relacionadas** | Estende ADR-0015 (políticas corporativas no Windows) e ADR-0016 |

## Contexto

As listas do monBlock (6.452 domínios na categoria Adulto) nunca serão completas. No teste real de 2026-11-28, `porndos.com`, fora da lista, abriu no Dia.

- A Camada 1 (hosts) e a Camada 2 (`URLBlocklist`) não conhecem o domínio.
- A Camada 3 no Windows só vê o título da janela. No Dia, o título vem sem domínio e cortado em ~35 caracteres.

### Riscos Identificados e Problemas a Resolver

1. **Sites adultos fora da lista:** carregam nos navegadores. Isso fura a proteção central do produto.
2. **DoH:** desligado por política (para o hosts valer), o navegador não tinha nenhum filtro de DNS.
3. **Rollback no Windows:** sem um contrato de "valor ausente" no Registro, desligar o DNS família deixaria `DnsOverHttpsTemplates` para trás. O drift não perceberia.

---

## 2. Decisão de Arquitetura

### 2.1 Comportamento

Com a categoria `adult` ativa (`familyDnsFor`), as políticas dos navegadores passam a ter:

- **Chromium** (Chrome, Edge, Brave, Chromium, Vivaldi, Dia, Arc):
  - `DnsOverHttpsMode=secure`;
  - `DnsOverHttpsTemplates=https://family.cloudflare-dns.com/dns-query`.
- **Firefox:** `DNSOverHTTPS {Enabled: true, ProviderURL, Locked: true, Fallback: false}`.
- **Endpoint:** constante no código (`FAMILY_DNS_DOH_TEMPLATE`), nunca vem de entrada externa.

Sem a categoria, volta o comportamento anterior: DoH `off`, e o template removido.

### 2.2 Evidência

Spike S1 (`docs/ai/reports/2026-11-29-spike-dns-familia.md`), feito no Windows 11, fora de domínio AD:

- `porndos.com` dá `ERR_ADDRESS_INVALID` no Chrome, no Edge e no Dia;
- example.org, google.com e github.com carregam;
- o hosts continua valendo: um domínio só no hosts não carrega;
- `localhost` e nomes NetBIOS resolvem.

### Matriz de Avaliação de Alternativas (Trade-off Matrix)

| Alternativa | Cobre sites fora da lista | Risco | Decisão |
| :--- | :--- | :--- | :--- |
| **DoH `secure` + Cloudflare Family por política** | Sim, nos navegadores com política | Sem a Cloudflare, o navegador fica sem DNS (falha fechada) | **Escolhida** |
| DoH `automatic` + template | **Não**: no S1 o site carregou mesmo com a Cloudflare acessível (o navegador volta ao DNS do sistema quando a resposta é `0.0.0.0`) | — | Rejeitada |
| Só palavras-chave no título | Parcial: o título real do caso não casa sem `fuck*`, que dá falso positivo | Baixo | Mantida como complemento (fase A) |
| DNS do sistema (`1.1.1.3` no adaptador) + filtro WFP/proxy | Sim, em todos os apps | Quebra VPN e rede corporativa; é um produto à parte | Evolução futura |

### 2.3 Semântica entre camadas

- **Allowlist e grants de domínio:** não furam o DNS família. Um domínio liberado que a Cloudflare bloqueie (adulto ou malware) continua sem resolver.
  - É aceito: as liberações existem para estudo e trabalho, e a Cloudflare Family só bloqueia adulto e malware.
- **Grant `*` (pausa total do Ajudante):** também não desliga o DNS família. A pausa vale para as listas do monBlock, não para o filtro de adulto.
- **Desligar o filtro:** o Ajudante desliga a categoria Adulto. No próximo ciclo o daemon grava `DnsOverHttpsMode=off` e remove o template. É também a **contingência sem release**, se a Cloudflare ficar fora do ar.
- **Extensões de VPN/proxy no navegador:** anulam o DoH. É um risco conhecido; as políticas de extensões ficam fora do escopo.

---

## 3. Matriz de Implementação Técnica (*IN-CODE*)

### 3.1 Daemon / enforcers

- `src/enforcers/browser-policy-enforcer.ts`:
  - `BrowserPolicyParams.familyDns`;
  - `FAMILY_DNS_DOH_TEMPLATE`;
  - `familyDnsFor()`;
  - o JSON (Linux) e o mobileconfig/plist (macOS) herdam daqui.
- `src/enforcers/platform-enforcer.ts`: o plist Chromium do macOS leva o modo e o template.
- `src/enforcers/windows-platform-enforcer.ts`:
  - `ManagedRegistryKey.absent`: o `.reg` emite `"nome"=-`, e o drift acusa um valor presente que deveria estar ausente;
  - `restoreSystemCleanState` apaga `DnsOverHttpsTemplates`.
- `packaging/windows/uninstall.ps1` e `scripts/windows/uninstall-dev.ps1` apagam `DnsOverHttpsTemplates`.
  - No macOS e no Linux o template vive nos mesmos arquivos de política que a limpeza já remove inteiros.

### 3.2 Frontend

O onboarding descreve a categoria Adulto como "Lista de sites + palavras-chave + filtro de DNS da Cloudflare nos navegadores".

---

## 4. Consequências

- **Privacidade:** com Adulto ativo, as consultas DNS feitas pelos navegadores com política vão para a Cloudflare (DoH cifrado). Nenhum dado do monBlock vai junto.
- **Disponibilidade:** a navegação depende da Cloudflare Family. O modo de falha é fechado (nada vaza). A contingência está na seção 2.3.
- **UX:** o bloqueio aparece como o erro genérico do navegador ("Não é possível acessar esse site", `ERR_ADDRESS_INVALID`), não como a página do monBlock.
- **Mudança de política:** o Dia aplica uma política nova só depois de reiniciar o navegador.
- **Validado em máquina (Windows 11):** Dia, Chrome, Edge, Brave e Firefox. Ver o complemento do relatório do S1.
- **Efeito colateral bem-vindo:** a Cloudflare Family força o SafeSearch do Google (`www.google.com` → `forcesafesearch.google.com`).
- **Não validado em máquina:**
  - macOS e Linux (só testes unitários);
  - captive portal real e VPN com split-DNS.
