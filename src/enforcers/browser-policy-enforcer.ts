// MARK: - Tipos e Contratos de Políticas de Navegadores

/**
 * Parâmetros de entrada para geração das políticas corporativas multi-navegador.
 */
export interface BrowserPolicyParams {
  blockedDomains: string[];
  allowlistDomains: string[];
  lockIncognito: boolean;
  /**
   * DNS família: DoH `secure` travado na Cloudflare for Families, que bloqueia sites adultos fora das
   * listas (plano 2026-11-29 v2, fase B; spike S1). Padrão desligado (DoH `off`, como antes).
   */
  familyDns?: boolean;
}

/** Endpoint DoH da Cloudflare for Families (adulto + malware). Constante: nunca vem de entrada externa. */
export const FAMILY_DNS_DOH_TEMPLATE = 'https://family.cloudflare-dns.com/dns-query';

/** O DNS família acompanha a categoria Adulto; desligá-la (pelo Ajudante) é a contingência sem release. */
export const familyDnsFor = (enabledCategories: readonly string[]): boolean => enabledCategories.includes('adult');

// MARK: - Construtor de Políticas Multi-Browser (Chromium & Firefox)

/**
 * Gera os manifestos de políticas gerenciadas para navegadores baseados em Chromium
 * (Chrome, Brave, Edge, Arc, Vivaldi, Opera) e Firefox.
 *
 * DoH: com `familyDns`, modo `secure` travado na Cloudflare for Families (o navegador ainda lê o
 * hosts, S1); sem ele, DoH desligado para garantir a camada `/etc/hosts`. O modo `automatic` não serve:
 * o navegador volta ao DNS do sistema quando a família responde `0.0.0.0` (S1).
 * Aplica `URLBlocklist`/`URLAllowlist` (com precedência de exceções) e controla
 * a disponibilidade de janelas anônimas/privadas conforme `lockIncognito`.
 *
 * @param params Domínios bloqueados, domínios liberados (allowlist), trava de modo anônimo e DNS família.
 * @returns Objetos `chromiumPolicy` e `firefoxPolicy` prontos para serialização.
 */
export function buildBrowserPolicies(params: BrowserPolicyParams): {
  chromiumPolicy: Record<string, unknown>;
  firefoxPolicy: Record<string, unknown>;
} {
  const family = params.familyDns === true;
  const chromiumPolicy: Record<string, unknown> = {
    URLBlocklist: params.blockedDomains,
    URLAllowlist: params.allowlistDomains,
    DnsOverHttpsMode: family ? 'secure' : 'off',
    ...(family ? { DnsOverHttpsTemplates: FAMILY_DNS_DOH_TEMPLATE } : {}),
    IncognitoModeAvailability: params.lockIncognito ? 1 : 0,
  };

  const firefoxPolicy: Record<string, unknown> = {
    policies: {
      WebsiteFilter: {
        Block: params.blockedDomains.map((d) => `*://*.${d}/*`),
        Exceptions: params.allowlistDomains.map((d) => `*://*.${d}/*`),
      },
      DNSOverHTTPS: family
        ? { Enabled: true, ProviderURL: FAMILY_DNS_DOH_TEMPLATE, Locked: true, Fallback: false }
        : { Enabled: false, Locked: true },
      DisablePrivateBrowsing: params.lockIncognito,
    },
  };

  return { chromiumPolicy, firefoxPolicy };
}
