#!/usr/bin/env bash
# The whole test suite in four copies of the project at once (about a minute and a half instead of five). The tests share
# a database file inside the project folder, so parts may run together only in separate copies.
#   bash scripts/dev/test-parallel.sh [folder for the copies]
set -uo pipefail
cd "$(dirname "$0")/../.."; root=$PWD
out=${1:-$(mktemp -d)}; mkdir -p "$out"
for i in 1 2 3 4; do
  rm -rf "$out/part$i"; mkdir "$out/part$i"
  git ls-files -co --exclude-standard -z | while IFS= read -r -d '' f; do [ -e "$f" ] && printf '%s\0' "$f"; done |
    tar cf - --null -T - | tar xf - -C "$out/part$i"
  ln -s "$root/node_modules" "$out/part$i/node_modules"
done
pids=()
for i in 1 2 3 4; do (cd "$out/part$i" && npx vitest run --exclude ".claude/**" --shard="$i/4" >"$out/part$i.log" 2>&1) & pids+=($!); done
status=0; for p in "${pids[@]}"; do wait "$p" || status=1; done
grep -hE "^ FAIL|^[A-Za-z]*Error:|Tests  " "$out"/part?.log | sort | uniq | head -40
echo "logs: $out/part1.log … part4.log"; exit $status
