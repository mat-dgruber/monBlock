/**
 * @file browser-policy-family-dns.test.ts
 * @description DNS família no construtor comum de políticas (macOS, Linux e Windows) — plano 2026-11-29 v2, fase B.
 */
import { describe, it, expect } from 'vitest';
import { FAMILY_DNS_DOH_TEMPLATE, buildBrowserPolicies, familyDnsFor } from '../../src/enforcers/browser-policy-enforcer.js';
import { generateChromiumAndSafariPlist, generateFirefoxPlist } from '../../src/enforcers/platform-enforcer.js';

const base = { blockedDomains: ['a.com'], allowlistDomains: [], lockIncognito: true };

describe('DNS família nas políticas dos navegadores', () => {
  it('acompanha a categoria Adulto', () => {
    expect(familyDnsFor(['adult', 'gambling'])).toBe(true);
    expect(familyDnsFor(['gambling'])).toBe(false);
  });

  it('ligado: Chromium em secure com o template; Firefox travado na família, sem fallback', () => {
    // Act
    const { chromiumPolicy, firefoxPolicy } = buildBrowserPolicies({ ...base, familyDns: true });

    // Assert
    expect(chromiumPolicy.DnsOverHttpsMode).toBe('secure');
    expect(chromiumPolicy.DnsOverHttpsTemplates).toBe(FAMILY_DNS_DOH_TEMPLATE);
    expect((firefoxPolicy.policies as Record<string, unknown>).DNSOverHTTPS).toEqual({
      Enabled: true,
      ProviderURL: FAMILY_DNS_DOH_TEMPLATE,
      Locked: true,
      Fallback: false,
    });
  });

  it('desligado (padrão): DoH off, sem template, como antes', () => {
    // Act
    const { chromiumPolicy, firefoxPolicy } = buildBrowserPolicies(base);

    // Assert
    expect(chromiumPolicy.DnsOverHttpsMode).toBe('off');
    expect(chromiumPolicy).not.toHaveProperty('DnsOverHttpsTemplates');
    expect((firefoxPolicy.policies as Record<string, unknown>).DNSOverHTTPS).toEqual({ Enabled: false, Locked: true });
  });

  it('macOS: o plist Chromium leva o modo e o template quando ligado, e só o off quando desligado', () => {
    const on = generateChromiumAndSafariPlist({ ...base, familyDns: true });
    expect(on).toContain('<key>DnsOverHttpsMode</key>\n    <string>secure</string>');
    expect(on).toContain(`<key>DnsOverHttpsTemplates</key>\n    <string>${FAMILY_DNS_DOH_TEMPLATE}</string>`);

    const off = generateChromiumAndSafariPlist(base);
    expect(off).toContain('<key>DnsOverHttpsMode</key>\n    <string>off</string>');
    expect(off).not.toContain('DnsOverHttpsTemplates');
  });

  it('macOS: o plist do Firefox leva o ProviderURL quando ligado', () => {
    expect(generateFirefoxPlist({ ...base, familyDns: true })).toContain(`<string>${FAMILY_DNS_DOH_TEMPLATE}</string>`);
  });
});
