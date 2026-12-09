<!--
================================================================================
LOG DE MANUTENÇÃO DE DOCUMENTAÇÃO
--------------------------------------------------------------------------------
Data       | Autor          | Descrição
--------------------------------------------------------------------------------
2026-12-09 | Matheus Diniz  | Criação da ADR 0020: manifesto de release assinado (Ed25519) e assinatura de plataforma opcional.
================================================================================
-->

# ADR 0020: Manifesto de release assinado (Ed25519) e assinatura de plataforma no build

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | **Implementada** (2026-12-09) |
| **Decisores** | Matheus Diniz |
| **Tags** | `security`, `supply-chain`, `updater`, `release` |
| **Impacto Sistêmico** | Alto (todo instalador oferecido pelo app) |
| **ADRs Relacionadas** | ADR-0012 (SHA-256 nas atualizações, substituída na parte de origem do hash); ADR-0019 (mesmo padrão Ed25519) |
| **Spec** | `docs/ai/specs/2026-12-09-assinatura-releases-updater-design.md` |

## Contexto

O updater obtinha o SHA-256 do asset `.sha256` ou das notas da **mesma** release do instalador. Quem controlasse a release (conta GitHub ou token comprometido) trocava instalador e hash juntos, e o app abria um executável que eleva para SYSTEM/root. Além disso, nenhum binário tem Authenticode nem Developer ID.

## Decisão

1. **Chave de releases Ed25519**, gerada por `scripts/release-sign.mjs keygen`. A privada fica só no 1Password do autor; a pública é constante em `src/main/release-key.ts`.
2. Cada release estável publica `monBlock-<versão>.manifest.json` (`{schema, version, files[{name, sha256}]}`) e o `.sig` (Ed25519 sobre os bytes exatos).
3. O updater (`src/main/updater.ts`) verifica a assinatura **antes** do parse, exige `version` igual à tag, pega o hash do instalador pelo nome e só então oferece o download. Qualquer falha: nenhuma atualização. `.sha256` e notas deixam de ser confiáveis para o app (o `.sha256` continua para conferência manual). `allowUnverified` foi removido.
4. **Assinatura de plataforma opcional no build:**
   - Windows: `MONBLOCK_SIGN_CMD` (comando do provedor com `$f`) assina `monblockd.exe`, `monBlock.exe`, Setup e desinstalador (`SignTool` do Inno), conferindo `Get-AuthenticodeSignature`.
   - macOS: `MONBLOCK_CODESIGN_ID` passa a usar hardened runtime + timestamp; `MONBLOCK_NOTARY_PROFILE` notariza e grampeia `.pkg` e `.app`.
   - Sem as variáveis, o build é o de antes (CI de PR sem segredos).

## Alternativas

- **Só Authenticode verificado pelo app:** depende de certificado pago e não cobre macOS. Complementar.
- **electron-updater/Squirrel:** dependência grande e troca do instalador Inno. Rejeitada.
- **Sigstore/cosign:** verificação online e dependência no app. Rejeitada.

## Consequências

- Comprometer a conta GitHub não basta para entregar binário pelo updater; é preciso também a chave do 1Password.
- Releases antigas (sem manifesto) não são oferecidas pelo app. Pre-releases continuam fora (`/releases/latest`).
- **Chave perdida:** sem atualização pelo app até uma versão nova ser instalada à mão. **Chave vazada:** release de emergência assinada pela antiga com a nova chave embutida + aviso público; não há revogação online (limite aceito).
- Authenticode e Developer ID **adiados** por decisão do autor (custo): o SmartScreen e o Gatekeeper continuam avisando; o README documenta como abrir.
