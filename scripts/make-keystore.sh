#!/usr/bin/env bash
# Creates your personal Android release signing key and prints the values to paste into GitHub secrets.
# Run once on your own computer (needs Java's keytool). Keep the .jks file and passwords OFFLINE,
# next to your seed backup. If you lose them, you cannot update the installed app without reinstalling.
set -euo pipefail

OUT="${1:-kmv-release.jks}"
ALIAS="kmv"
if [ -e "$OUT" ]; then echo "$OUT already exists, refusing to overwrite." >&2; exit 1; fi

read -r -s -p "Choose a keystore password (12+ chars): " PW; echo
read -r -s -p "Repeat it: " PW2; echo
[ "$PW" = "$PW2" ] || { echo "Passwords differ." >&2; exit 1; }
[ ${#PW} -ge 12 ] || { echo "Too short." >&2; exit 1; }

keytool -genkeypair -v -keystore "$OUT" -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10000 \
  -storepass "$PW" -keypass "$PW" -dname "CN=KASH MONI VAULT, O=Personal, C=NG"

echo
echo "Add these GitHub repository secrets (Settings > Secrets and variables > Actions):"
echo "  KMV_KEYSTORE_BASE64  = (the long text in kmv-release.base64.txt)"
echo "  KMV_KEYSTORE_PASSWORD = the password you just typed"
echo "  KMV_KEY_ALIAS        = $ALIAS"
echo "  KMV_KEY_PASSWORD     = the password you just typed"
base64 < "$OUT" | tr -d '\n' > kmv-release.base64.txt
echo
echo "Wrote kmv-release.base64.txt. Delete it after pasting the secret."
