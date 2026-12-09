<!--
================================================================================
LOG DE MANUTENÇÃO DE DOCUMENTAÇÃO
--------------------------------------------------------------------------------
Data       | Autor          | Descrição
--------------------------------------------------------------------------------
2026-12-09 | Matheus Diniz  | Registro consolidado da sessão de prontidão para publicação.
================================================================================
-->

# Registro de Desenvolvimento — 2026-12-09

| Metadado | Detalhe |
| :-- | :-- |
| **Escopo Principal** | Prontidão para publicação: documentos legais 2.0 e releases assinadas |
| **Commits Gerados** | 5 (incluindo este registro) |
| **Arquivos Modificados** | 22 |
| **Versão SemVer** | Sem alteração (0.12.0). O próximo release deve ser **0.13.0** (`feat`) |
| **ADRs Vinculadas / Geradas** | `docs/adrs/0020-assinatura-de-releases-e-updater-autenticado.md` |

---

## 1. Visão Geral das Alterações

A sessão começou com um levantamento de prontidão para publicar (`docs/ai/reports/2026-12-09-prontidao-publicacao.md`). O `dev` local estava 91 commits atrás de `origin/dev` e foi atualizado por fast-forward. Dois bloqueadores foram resolvidos: os documentos legais contradiziam o produto, e o updater confiava num hash vindo da mesma release do instalador. Agora o app só oferece atualizações com manifesto assinado por uma chave que não está no GitHub. A assinatura de plataforma (Authenticode e Developer ID) ficou pronta no pipeline, mas desligada por decisão do autor.

---

## 2. Arquitetura Afetada & Decisões (ADRs)

- `docs/adrs/0020-assinatura-de-releases-e-updater-autenticado.md`: manifesto `monBlock-<versão>.manifest.json` com assinatura Ed25519. A chave privada fica num documento do 1Password, e a pública em `src/main/release-key.ts`. O updater é fail-closed. A assinatura de plataforma é opcional, ativada por variáveis de ambiente.

```mermaid
graph LR
    Autor[Autor + 1Password] -->|release-sign.mjs sign| Manifesto[manifest.json + .sig]
    Manifesto --> GH[GitHub Release]
    Instalador[Setup.exe / .pkg] --> GH
    App[Updater no app] -->|1. baixa manifesto e .sig| GH
    App -->|2. verifica Ed25519 com release-key.ts| App
    App -->|3. baixa instalador e confere SHA-256 do manifesto| GH
```

---

## 3. Mapa de Arquivos Modificados

| Arquivo | Camada | Resumo |
| :-- | :-- | :-- |
| `docs/legal/privacy-policy.md`, `terms-of-use.md` | Legal | Versão 2.0 alinhada à 0.12.0: terceiros, Windows/macOS, licença, contato, bases legais e foro |
| `docs/ai/specs/2026-11-09-revisao-documentos-legais-design.md` | Spec | v2 aprovada |
| `src/renderer/index.html`, `renderer.css` | UI | Resumo legal do app corrigido; URLs quebram dentro do diálogo |
| `src/main/updater.ts`, `src/main/release-key.ts` | Main | Verificação do manifesto Ed25519; remove a extração do SHA-256 das notas e o `allowUnverified` |
| `scripts/release-sign.mjs` | Release | `keygen` e `sign` |
| `tests/main/updater.test.ts`, `release-sign.test.ts` | Testes | 10 casos do manifesto, teste de ida e volta e guarda da chave pública real |
| `scripts/build-windows-setup.ps1`, `packaging/windows/monblock.iss` | Build | Authenticode opcional (`MONBLOCK_SIGN_CMD`) |
| `scripts/build-app.sh`, `build-pkg.sh`, `build-daemon-sea.sh` | Build | Hardened runtime + timestamp com Developer ID; notarização opcional |
| `docs/adrs/0020-*`, `docs/adrs/README.md` | Governança | Nova ADR |
| `README.md`, `CHANGELOG.md` | Docs | Privacidade, licença, Gatekeeper, "Publicar uma release" e `[Unreleased]` |
| `docs/ai/reports/2026-12-09-prontidao-publicacao.md`, `docs/ai/specs/2026-12-09-assinatura-releases-updater-design.md` | Docs IA | Relatório e spec aprovada |

---

## 4. Detalhamento por Commit

1. `docs(legal)`: alinhar política e termos 2.0 à versão 0.12.0.
2. `fix(ui)`: alinhar o resumo de privacidade e termos do app aos documentos 2.0.
3. `feat(updater)`: exigir manifesto de release assinado em Ed25519.
4. `build(release)`: assinatura de plataforma opcional no Windows e no macOS.
5. `docs(release)`: registrar ADR-0020, prontidão de publicação e guia de release.

---

## 5. Validação

- `npm run typecheck`: OK.
- `npm test`: 579/579 (50 arquivos).
- `npm run build`: OK.
- Ponta a ponta com a chave real: um manifesto assinado via `op document get` foi aceito por `verifyReleaseManifest` com a chave embutida.
- `shellcheck`: não instalado localmente. Roda no CI.

## 6. Pendências

- Bump para 0.13.0 e primeira release **estável** com o manifesto anexado. A 0.12.0 instalada recebe a 0.13.0 pelo updater antigo (confia no `.sha256` da release); da 0.13.0 em diante vale o manifesto assinado. Por isso o `.sha256` continua anexado.
- Authenticode e Apple Developer ID adiados (custo). O SmartScreen e o Gatekeeper vão avisar.
- Revisão dos documentos legais por advogado, adiada pelo autor.
- Matriz de testes manuais em VM limpa (relatório de prontidão).
