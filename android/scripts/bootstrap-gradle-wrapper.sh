#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ANDROID_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
WRAPPER_DIR="$ANDROID_ROOT/gradle/wrapper"
WRAPPER_JAR="$WRAPPER_DIR/gradle-wrapper.jar"
WRAPPER_URL='https://raw.githubusercontent.com/gradle/gradle/v8.9.0/gradle/wrapper/gradle-wrapper.jar'
EXPECTED='498495120a03b9a6ab5d155f5de3c8f0d986a449153702fb80fc80e134484f17'

if [ -s "$WRAPPER_JAR" ]; then
  ACTUAL=$(sha256sum "$WRAPPER_JAR" 2>/dev/null | awk '{print $1}' || shasum -a 256 "$WRAPPER_JAR" | awk '{print $1}')
  [ "$ACTUAL" = "$EXPECTED" ] || { echo "ERROR: Gradle wrapper JAR checksum mismatch" >&2; exit 1; }
  exit 0
fi

mkdir -p "$WRAPPER_DIR"
TMP="$WRAPPER_JAR.download"
trap 'rm -f "$TMP"' EXIT HUP INT TERM
if command -v curl >/dev/null 2>&1; then
  curl --fail --location --silent --show-error --retry 3 "$WRAPPER_URL" --output "$TMP"
elif command -v wget >/dev/null 2>&1; then
  wget --quiet "$WRAPPER_URL" --output-document="$TMP"
else
  echo 'ERROR: curl or wget is required to bootstrap the official Gradle wrapper JAR' >&2
  exit 1
fi
ACTUAL=$(sha256sum "$TMP" 2>/dev/null | awk '{print $1}' || shasum -a 256 "$TMP" | awk '{print $1}')
if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo "ERROR: downloaded Gradle wrapper JAR checksum mismatch" >&2
  exit 1
fi
mv "$TMP" "$WRAPPER_JAR"
trap - EXIT HUP INT TERM
printf '%s\n' 'Gradle 8.9 wrapper JAR verified and installed.'
