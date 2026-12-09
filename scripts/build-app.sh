#!/bin/sh
# Gera build/monBlock.app: Electron.app do node_modules + código do app + monblockd.pkg em Resources
# (o botão "Reinstalar serviço" abre process.resourcesPath/monblockd.pkg). Sem dependência nova:
# o app não tem dependências de runtime (spec 2026-11-06-empacotamento-app-macos-design.md).
# Assinatura: MONBLOCK_CODESIGN_ID="Developer ID Application: ..." (padrão: ad-hoc "-").
set -eu

VERSION=$(node -p "require('./package.json').version")
APP=build/monBlock.app
RES="$APP/Contents/Resources"
PLIST="$APP/Contents/Info.plist"

# Sempre: o .pkg embutido sai da mesma versão do código (o SEA do daemon é reaproveitado).
sh scripts/build-pkg.sh

# npm sem scripts de instalação (ex.: CI) não baixa o binário do Electron; o install.js do pacote baixa.
[ -d node_modules/electron/dist/Electron.app ] || node node_modules/electron/install.js

rm -rf "$APP"
cp -R node_modules/electron/dist/Electron.app "$APP"
rm -f "$RES/default_app.asar"
mkdir -p "$RES/app/docs"
cp package.json "$RES/app/"
cp -R dist "$RES/app/"
# index.html carrega ../../docs/design/tokens.css; o main abre docs/design/blocked-page.html.
cp -R docs/design "$RES/app/docs/"
cp build/monblockd.pkg "$RES/"
# Ícone CCAT: o Info.plist do Electron já aponta CFBundleIconFile=electron.icns.
cp packaging/macos/monBlock.icns "$RES/electron.icns"
ln -sf Electron "$APP/Contents/MacOS/monBlock"

# ponytail: CFBundleExecutable fica "Electron" (os helpers são achados por esse nome); renomear = renomear os 4 helpers.
plutil -replace CFBundleName -string monBlock "$PLIST"
plutil -replace CFBundleDisplayName -string monBlock "$PLIST"
plutil -replace CFBundleIdentifier -string com.ccat.monblock "$PLIST"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"
plutil -replace CFBundleVersion -string "$VERSION" "$PLIST"
# Sem esta chave o macOS não mostra o pedido de Automação e nega em silêncio: o watcher (palavras-chave) não lê as abas.
plutil -replace NSAppleEventsUsageDescription -string "O monBlock lê o endereço e o título da aba em foco do navegador para bloquear sites e palavras-chave que você escolheu." "$PLIST"

xattr -cr "$APP" 2>/dev/null || true
# ponytail: --deep serve ao ad-hoc; release com Developer ID assina de dentro para fora + notarização.
if [ -n "${MONBLOCK_CODESIGN_ID:-}" ]; then
  # Developer ID: hardened runtime + timestamp, exigidos pela notarização (ADR-0020).
  codesign --force --deep --options runtime --timestamp --sign "$MONBLOCK_CODESIGN_ID" "$APP"
else
  codesign --force --deep --sign - "$APP"
fi
codesign --verify --deep --strict "$APP"
if [ -n "${MONBLOCK_NOTARY_PROFILE:-}" ]; then
  ditto -c -k --keepParent "$APP" build/monBlock-notarize.zip
  xcrun notarytool submit build/monBlock-notarize.zip --keychain-profile "$MONBLOCK_NOTARY_PROFILE" --wait
  xcrun stapler staple "$APP"
  rm -f build/monBlock-notarize.zip
fi
echo "ok: $APP ($VERSION)"
