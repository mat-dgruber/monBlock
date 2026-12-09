import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compareSemver,
  checkForAppUpdates,
  downloadAppUpdate,
} from '../../src/main/updater.js';

describe('AppUpdater (src/main/updater.ts)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-updater-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('compareSemver', () => {
    it('deve comparar corretamente versões SemVer com e sem prefixo "v"', () => {
      expect(compareSemver('v0.8.2', 'v0.8.1')).toBeGreaterThan(0);
      expect(compareSemver('0.8.1', '0.8.2')).toBeLessThan(0);
      expect(compareSemver('v0.8.1', '0.8.1')).toBe(0);
      expect(compareSemver('1.0.0', '0.9.9')).toBeGreaterThan(0);
      expect(compareSemver('0.9.0', '0.8.10')).toBeGreaterThan(0);
      expect(compareSemver('0.8.1', '0.8.1-beta')).toBeGreaterThan(0);
    });
  });

  describe('checkForAppUpdates com manifesto assinado (ADR-0020)', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const PUB = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const HASH = 'a'.repeat(64);
    const SETUP = 'monBlock-Setup-0.13.0.exe';
    const base = 'https://github.com/test/repo/releases/download/v0.13.0/';

    const signedRelease = (opts: {
      manifest?: object;
      signWith?: crypto.KeyObject;
      tamper?: boolean;
      assets?: string[];
      body?: string;
      oversized?: boolean;
    } = {}) => {
      const manifest = Buffer.from(
        opts.oversized
          ? 'x'.repeat(70_000)
          : JSON.stringify(opts.manifest ?? { schema: 1, version: '0.13.0', files: [{ name: SETUP, sha256: HASH }] })
      );
      const sig = crypto.sign(null, manifest, opts.signWith ?? privateKey);
      if (opts.tamper) manifest[manifest.length - 2] ^= 1;
      const assets = opts.assets ?? [SETUP, `${SETUP}.sha256`, 'monBlock-0.13.0.manifest.json', 'monBlock-0.13.0.manifest.json.sig'];
      const bin = (b: Buffer) => ({ ok: true, status: 200, arrayBuffer: async () => b, text: async () => b.toString() });
      return vi.fn(async (url: string) => {
        if (url.endsWith('.manifest.json')) return bin(manifest) as any;
        if (url.endsWith('.manifest.json.sig')) return bin(Buffer.from(sig.toString('base64'))) as any;
        if (url.endsWith('.sha256')) return bin(Buffer.from(`${'b'.repeat(64)}  ${SETUP}\n`)) as any;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.13.0',
            body: opts.body ?? 'Notas',
            assets: assets.map((name) => ({ name, browser_download_url: base + name })),
          }),
        } as any;
      });
    };

    const check = (fetchFn: ReturnType<typeof signedRelease>, platform: NodeJS.Platform = 'win32') =>
      checkForAppUpdates({ currentVersion: '0.12.0', repo: 'test/repo', platform, publicKey: PUB, fetchFn: fetchFn as unknown as typeof fetch });

    it('usa o hash do manifesto assinado e ignora o .sha256 e as notas', async () => {
      // Arrange
      const fetchFn = signedRelease({ body: `SHA256: ${'c'.repeat(64)}` });

      // Act
      const r = await check(fetchFn);

      // Assert
      expect(r.hasUpdate).toBe(true);
      expect(r.installerUrl).toBe(base + SETUP);
      expect(r.sha256).toBe(HASH);
      expect(r.error).toBeUndefined();
    });

    it('assinatura adulterada: recusa sem oferecer instalador', async () => {
      const r = await check(signedRelease({ tamper: true }));
      expect(r.hasUpdate).toBe(false);
      expect(r.installerUrl).toBeUndefined();
      expect(r.sha256).toBeUndefined();
      expect(r.error).toMatch(/assinatura/i);
    });

    it('chave diferente: recusa', async () => {
      const other = crypto.generateKeyPairSync('ed25519').privateKey;
      const r = await check(signedRelease({ signWith: other }));
      expect(r.hasUpdate).toBe(false);
      expect(r.error).toMatch(/assinatura/i);
    });

    it('manifesto de outra versão (replay/downgrade): recusa', async () => {
      const r = await check(signedRelease({ manifest: { schema: 1, version: '0.11.0', files: [{ name: SETUP, sha256: HASH }] } }));
      expect(r.hasUpdate).toBe(false);
      expect(r.error).toMatch(/vers/i);
    });

    it('instalador fora do manifesto: recusa', async () => {
      const r = await check(signedRelease({ manifest: { schema: 1, version: '0.13.0', files: [{ name: 'outro.exe', sha256: HASH }] } }));
      expect(r.hasUpdate).toBe(false);
      expect(r.installerUrl).toBeUndefined();
    });

    it('release sem manifesto (versões antigas): recusa', async () => {
      const r = await check(signedRelease({ assets: [SETUP, `${SETUP}.sha256`] }));
      expect(r.hasUpdate).toBe(false);
      expect(r.error).toMatch(/assinatura/i);
    });

    it('manifesto acima de 64 KB: recusa antes de verificar', async () => {
      const r = await check(signedRelease({ oversized: true }));
      expect(r.hasUpdate).toBe(false);
    });

    it('não aponta update se a versão remota for menor ou igual à atual', async () => {
      const r = await checkForAppUpdates({
        currentVersion: '0.13.0',
        repo: 'test/repo',
        platform: 'win32',
        publicKey: PUB,
        fetchFn: signedRelease() as unknown as typeof fetch,
      });
      expect(r.hasUpdate).toBe(false);
      expect(r.latestVersion).toBe('0.13.0');
    });

    it('release sem instalador da plataforma não oferece arquivo', async () => {
      const r = await check(signedRelease(), 'darwin');
      expect(r.installerUrl).toBeUndefined();
    });

    it('degrada graciosamente em HTTP 403 (rate limit)', async () => {
      const fetchFn = vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'rate limit exceeded' });
      const r = await checkForAppUpdates({ currentVersion: '0.12.0', fetchFn: fetchFn as unknown as typeof fetch });
      expect(r.hasUpdate).toBe(false);
      expect(r.error).toContain('403');
    });
  });

  describe('downloadAppUpdate', () => {
    it('deve baixar o pacote, validar hash SHA-256 e salvar no arquivo final', async () => {
      // Arrange
      const payloadContent = Buffer.from('conteudo-do-pacote-pkg-monblock');
      const expectedSha256 = crypto.createHash('sha256').update(payloadContent).digest('hex');
      const exactArrayBuffer = payloadContent.buffer.slice(
        payloadContent.byteOffset,
        payloadContent.byteOffset + payloadContent.byteLength
      );

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payloadContent.length) }),
        arrayBuffer: async () => exactArrayBuffer,
      });

      const progressSpy = vi.fn();

      // Act
      const result = await downloadAppUpdate({
        installerUrl: 'https://example.com/monblockd.pkg',
        expectedSha256,
        targetDir: tempDir,
        fetchFn: mockFetch as unknown as typeof fetch,
        onProgress: progressSpy,
      });

      // Assert
      expect(result.success).toBe(true);
      expect(result.installerPath).toBeDefined();
      expect(fs.existsSync(result.installerPath!)).toBe(true);
      expect(fs.readFileSync(result.installerPath!)).toEqual(payloadContent);
      expect(progressSpy).toHaveBeenCalledWith(100);
    });

    it('deve abortar e apagar arquivo temporário se o hash SHA-256 for divergente', async () => {
      // Arrange
      const payloadContent = Buffer.from('conteudo-adulterado');
      const fakeExpectedSha256 = '0000000000000000000000000000000000000000000000000000000000000000';

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payloadContent.length) }),
        arrayBuffer: async () => payloadContent.buffer,
      });

      // Act
      const result = await downloadAppUpdate({
        installerUrl: 'https://example.com/monblockd.pkg',
        expectedSha256: fakeExpectedSha256,
        targetDir: tempDir,
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      // Assert
      expect(result.success).toBe(false);
      expect(result.error).toContain('SHA-256 divergente');
      const filesInDir = fs.readdirSync(tempDir);
      expect(filesInDir.filter((f) => f.endsWith('.pkg') || f.endsWith('.download'))).toHaveLength(0);
    });

    it('deve recusar download de pacote sem expectedSha256 por padrão (Fail-Closed Zero-Trust)', async () => {
      const result = await downloadAppUpdate({
        installerUrl: 'https://example.com/monblockd.pkg',
        targetDir: tempDir,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Fail-Closed');
    });

  });
});
