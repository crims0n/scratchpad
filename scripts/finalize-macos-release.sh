#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Notarize and staple the local macOS disk image before credentials are removed.
# Verification runs separately on the staged DMG and app archive.
# Usage: finalize-macos-release.sh --assets-dir DIR
# Env: MACOS_SIGNING_IDENTITY, MACOS_SIGNING_TEAM_ID, MACOS_SIGNING_KEYCHAIN,
#      APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH

set -euo pipefail

assets_dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --assets-dir) assets_dir=${2:?--assets-dir needs a directory}; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

: "${assets_dir:?--assets-dir must select local release assets}"
assets_dir=$(cd "$assets_dir" && pwd)

: "${MACOS_SIGNING_IDENTITY:?MACOS_SIGNING_IDENTITY must be set}" "${MACOS_SIGNING_TEAM_ID:?MACOS_SIGNING_TEAM_ID must be set}"
: "${APPLE_API_KEY:?APPLE_API_KEY must be set}" "${APPLE_API_ISSUER:?APPLE_API_ISSUER must be set}" "${APPLE_API_KEY_PATH:?APPLE_API_KEY_PATH must be set}"
fail() {
  echo "::error::$*"
  exit 1
}

# Work on a copy so a failed notarization leaves the staged DMG intact.
shopt -s nullglob
dmgs=("$assets_dir"/*_universal.dmg)
shopt -u nullglob
[[ ${#dmgs[@]} -eq 1 ]] || fail "Expected one universal DMG in the release, found ${#dmgs[@]}."
staged_dmg=${dmgs[0]}
dmg=${staged_dmg##*/}
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/macos-release.XXXXXX")
trap 'rm -rf "$work"' EXIT
cp "$staged_dmg" "$work/$dmg"
cd "$work"

# Tauri signs the DMG when an identity is configured; sign it here if not.
requirement="anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$MACOS_SIGNING_TEAM_ID\""
if ! codesign --verify --strict -R "=$requirement" "$dmg" 2>/dev/null; then
  : "${MACOS_SIGNING_KEYCHAIN:?MACOS_SIGNING_KEYCHAIN must be set to sign the DMG}"
  echo "Signing $dmg"
  codesign --force --timestamp --sign "$MACOS_SIGNING_IDENTITY" --keychain "$MACOS_SIGNING_KEYCHAIN" "$dmg"
fi

# Notarize and staple the DMG so it opens offline without a security prompt.
echo "Notarizing $dmg"
submission=$(xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
  --issuer "$APPLE_API_ISSUER" --wait --timeout 1h --output-format json) || true
submission_id=$(plutil -extract id raw -o - - <<< "$submission" 2>/dev/null || true)
status=$(plutil -extract status raw -o - - <<< "$submission" 2>/dev/null || true)
if [[ "$status" != "Accepted" ]]; then
  if [[ -n "$submission_id" ]]; then
    xcrun notarytool log "$submission_id" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
      --issuer "$APPLE_API_ISSUER" || true
  fi
  fail "Notarization of $dmg finished with status ${status:-unknown}: $submission"
fi
echo "Notarization accepted (submission $submission_id)"
xcrun stapler staple "$dmg"

cp "$dmg" "$staged_dmg"
cmp -s "$dmg" "$staged_dmg" || fail "Staged copy does not match stapled bytes: $dmg"
