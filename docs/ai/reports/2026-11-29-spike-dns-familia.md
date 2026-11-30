# Spike S1: DNS família (Cloudflare) por política nos navegadores

- **Data:** 2026-11-29
- **Plano:** `docs/ai/plans/2026-11-29-dns-familia-palavras-chave.md` (v2, aprovado)
- **Máquina:** Windows 11 Pro 10.0.26300, fora de domínio AD.
- **Navegadores:** Chrome, Edge e Dia 1.7.4.2. Brave e Firefox **não estão instalados**: não foram validados.
- **Veredito:** **GO com `DnsOverHttpsMode=secure`**. O `automatic` é inútil (ver item 4).

## Método

- **Daemon parado durante o teste:** senão o drift devolve `DnsOverHttpsMode=off`.
- **Políticas temporárias** em `Google\Chrome`, `Microsoft\Edge` e `TheBrowserCompany\Dia`:
  - `DnsOverHttpsMode`;
  - `DnsOverHttpsTemplates=https://family.cloudflare-dns.com/dns-query`.
- **Chrome e Edge** em headless (`--dump-dom`, perfil descartável). As políticas HKLM valem; o resultado foi lido do código de erro de rede.
- **Dia:** reiniciado no perfil do usuário (com autorização) e conferido visualmente pelo usuário.
- **Prova de que o navegador ainda lê o hosts:** a linha `0.0.0.0 example.net`, fora do bloco do monBlock e fora do `URLBlocklist`.
- **Rede sem Cloudflare:** regras de firewall de saída temporárias para `1.1.1.3`, `1.0.0.3`, `2606:4700:4700::1113` e `::1003`.

## Resultados

**Linha de base** (DoH `off`, monBlock ligado): `porndos.com` **carregou** no Chrome e no Edge (174 KB, "Free HD Porn Videos…").

**Com `secure` + template família:**

| # | Teste | Chrome | Edge | Dia |
|---|---|---|---|---|
| 1 | `porndos.com` | `ERR_ADDRESS_INVALID` ✅ | `ERR_ADDRESS_INVALID` ✅ | `ERR_ADDRESS_INVALID` ✅ (print do usuário) |
| 2 | `example.net` só no hosts | não carrega (`ERR_BLOCKED_BY_CLIENT`) ✅: **o hosts continua valendo** | idem ✅ | — |
| 3 | example.org / google.com / github.com | carregam; tempos na faixa da linha de base (0,7–2,7 s) ✅ | carregam ✅ | — |
| 5 | `localhost`, nome NetBIOS (`pcmd`) | resolvem (`CONNECTION_REFUSED` = nome achado, nada ouvindo) ✅ | ✅ | — |
| 4 | Rede sem Cloudflare Family | **nada resolve** (`ERR_NAME_NOT_RESOLVED`) | idem | — |

**Com `automatic` + template família:**

| Cenário | Chrome | Edge |
|---|---|---|
| Com Cloudflare acessível | `porndos.com` **carregou** ❌ | **carregou** ❌ |
| Sem Cloudflare | `porndos.com` **carregou** ❌ | **carregou** ❌ |

## Conclusões

1. **GO `secure`.** Bloqueia sites adultos fora da lista no Chrome, no Edge e no Dia. Mantém o hosts e os nomes locais. Não piora o tempo de carga.
2. **O `automatic` não serve:** o navegador volta para o DNS do sistema quando a resposta da família é `0.0.0.0`, e o site carrega.
3. **Modo de falha do `secure`:** sem acesso à Cloudflare Family, os navegadores ficam sem DNS. Falha fechada (nada vaza), mas a navegação para.
   - **Contingência sem release:** o Ajudante desliga a categoria Adulto, e o daemon volta `DnsOverHttpsMode=off` (plano v2, seção 8).
   - Registrar no ADR.
4. **Edge fora de domínio aceitou a política de DoH.** Não houve a restrição temida.
5. **UX:** o bloqueio aparece como erro genérico do navegador ("Não é possível acessar esse site"), não como a página do monBlock.
   - O título dessa aba é o domínio puro. A Camada 3 o avalia como domínio, que pode não estar na lista. Sem redirecionamento: aceito, o conteúdo não carrega.
   - Melhorar isso fica para o plano da mesma aba.
6. **Não validado:** captive portal real, VPN com split-DNS. Ficam como limitações do ADR.

## Complemento: Brave e Firefox (2026-11-29, build 0.11.0 instalada)

Os dois foram instalados depois do spike. O teste usou uma janela real com perfil descartável e leu o título da janela. O Brave headless não carregou nem `localhost`, então foi descartado como método.

| URL | Brave | Firefox |
|---|---|---|
| `porndos.com` (fora das listas) | página de erro (título = domínio) ✅ | "Servidor não encontrado" ✅ (DNS família) |
| `pornhub.com` (na lista) | bloqueado (título = domínio) ✅ | "Página bloqueada" ✅ (`WebsiteFilter`) |
| example.org / github.com | carregam ✅ | carregam ✅ |

As políticas foram gravadas pelo daemon:

- Brave: `DnsOverHttpsMode=secure` + template;
- Firefox: `DNSOverHTTPS` com `Enabled=1`, `ProviderURL`, `Locked=1` e `Fallback=0`.

**Extra:** pelo DNS família, `www.google.com` vira CNAME de `forcesafesearch.google.com`. O Google mostra "O SafeSearch foi definido para sempre filtrar pelo dispositivo ou rede", e resultados explícitos nem aparecem na busca.

## Limpeza

O restore conferiu, às 00:32:

- serviço `Running`;
- `DnsOverHttpsTemplates` removido nas 3 chaves;
- `DnsOverHttpsMode=off` regravado pelo daemon;
- probe do hosts removido;
- 0 regras de firewall `monblock-s1-*`;
- `pornhub.com` → `0.0.0.0`.
