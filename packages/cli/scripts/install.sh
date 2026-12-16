#!/bin/sh
# Release template. Keep tracing and automatic exports off even under sh -ax.
set +x +v +a
unset tb_join_secret
tb_join_secret=${TB_JOIN_TOKEN-}
unset TB_JOIN_TOKEN
set -eu
umask 077

version='@VERSION@'
release="https://github.com/TokenRollAI/tool-bridge/releases/download/cli-v$version"

fail() {
  printf 'tb install: %s\n' "$1" >&2
  exit 1
}

select_asset() {
  os=$(uname -s) || fail 'cannot identify operating system'
  cpu=$(uname -m) || fail 'cannot identify CPU architecture'
  case "$os:$cpu" in
    Linux:x86_64|Linux:amd64) asset=tb-linux-x64; expected='@tb-linux-x64@' ;;
    Linux:aarch64|Linux:arm64) asset=tb-linux-arm64; expected='@tb-linux-arm64@' ;;
    Darwin:arm64|Darwin:aarch64) asset=tb-darwin-arm64; expected='@tb-darwin-arm64@' ;;
    Darwin:x86_64|Darwin:amd64) asset=tb-darwin-x64; expected='@tb-darwin-x64@' ;;
    *) fail "unsupported platform: $os $cpu (requires Linux or macOS on x64 or arm64)" ;;
  esac
  [ "${#expected}" = 64 ] || fail 'missing release checksum; use install.sh from a CLI release'
  if command -v sha256sum >/dev/null 2>&1; then
    compute_sha256() { sha256sum; }
  elif command -v shasum >/dev/null 2>&1; then
    compute_sha256() { shasum -a 256; }
  else
    fail 'SHA-256 verification requires sha256sum or shasum'
  fi
}

verify() {
  digest=$(compute_sha256 < "$1") || fail "cannot compute SHA-256 for $1"
  [ "${digest%% *}" = "$expected" ] || fail "SHA-256 mismatch for $1 ($asset, cli-v$version)"
}

# Reject writable or redirected parents before placing a persistent executable.
check_owner() {
  info=$(stat -c '%u:%a' "$1" 2>/dev/null || stat -f '%u:%Lp' "$1") ||
    fail "cannot inspect permissions: $1"
  case "$info" in
    *[2367]?|*[2367]) fail "group or world writable path: $1" ;;
    "$uid":*) ;;
    *) fail "path must be owned by the current user: $1" ;;
  esac
}

check_dir() {
  [ ! -L "$1" ] && [ -d "$1" ] || fail "expected a real directory: $1"
  check_owner "$1"
}

check_binary() {
  [ ! -L "$binary" ] && [ -f "$binary" ] && [ -x "$binary" ] ||
    fail "refusing to replace an existing path: $binary"
  check_owner "$binary"
  verify "$binary"
}

cleanup() {
  rm -rf "$stage"
}

install_binary() {
  case ${HOME-} in /*) ;; *) fail 'HOME must be an absolute path' ;; esac
  uid=$(id -u) || fail 'cannot identify current user'
  dir=$HOME
  check_dir "$dir"
  for part in .local share tool-bridge cli "$version"; do
    dir=$dir/$part
    mkdir -p "$dir" || fail "cannot create directory: $dir"
    check_dir "$dir"
  done
  binary=$dir/tb
  if [ -e "$binary" ] || [ -L "$binary" ]; then
    check_binary
    return
  fi

  command -v curl >/dev/null 2>&1 || fail 'curl is required to download tb'
  stage=$(mktemp -d "$dir/.install.XXXXXX") || fail "cannot create temporary directory in $dir"
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  curl -q -fsSL --proto '=https' --proto-redir '=https' -o "$stage/tb" "$release/$asset" ||
    fail "download failed: $release/$asset"
  verify "$stage/tb"
  chmod 700 "$stage/tb" || fail "cannot make $asset executable"
  # A hard link publishes a complete file without overwriting a concurrent install.
  if ! ln "$stage/tb" "$dir/" 2>/dev/null; then
    [ -e "$binary" ] || fail "cannot link $binary (hard links required)"
    check_binary
  fi
  cleanup
  trap - EXIT HUP INT TERM
}

main() {
  [ "$(command -v printf)" = printf ] || fail 'a shell with builtin printf is required'
  select_asset
  install_binary
  if [ "$#" -ne 0 ]; then
    printf 'Tool Bridge %s verified: %s\n' "$version" "$binary" >&2
  fi
  if [ "$#" -eq 0 ]; then
    printf 'Installed tb %s at %s\n' "$version" "$binary"
  elif [ -n "$tb_join_secret" ]; then
    command printf '%s\n' "$tb_join_secret" | "$binary" join "$@" --token-stdin
  else
    exec "$binary" join "$@"
  fi
}

main "$@"
