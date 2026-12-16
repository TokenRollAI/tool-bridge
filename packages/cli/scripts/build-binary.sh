#!/bin/sh
set -eu

tb_package_dir=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
entry=${TB_BINARY_ENTRY:-"$tb_package_dir/dist/index.js"}
out=${TB_BINARY_OUT:-"$tb_package_dir/binary/tb"}
case $entry in /*) ;; *) entry=$PWD/$entry ;; esac
case $out in /*) ;; *) out=$PWD/$out ;; esac
if [ ! -f "$entry" ]; then
  echo "$entry is missing; run the package build before build:binary" >&2
  exit 1
fi

mkdir -p "$(dirname "$out")"
tb_build_dir=$(mktemp -d "${TMPDIR:-/tmp}/tb-cli-build.XXXXXX")
trap 'rm -rf -- "$tb_build_dir"' EXIT
trap 'exit 1' HUP INT TERM
cd "$tb_build_dir"

set --
if [ -n "${TB_BINARY_TARGET:-}" ]; then
  set -- "--target=$TB_BINARY_TARGET"
fi
# Plugin development needs package resolution, but never load local .env or bunfig.
bun build "$entry" --compile --compile-autoload-package-json --minify \
  --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --outfile "$out" "$@"
