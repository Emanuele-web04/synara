#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
mkdir -p /private/tmp/synara-cua-implementation
/usr/bin/clang -fobjc-arc -O2 -o /private/tmp/synara-cua-implementation/focus-probe \
  scripts/computer-use-fixtures/focus_probe.m \
  -framework AppKit -framework ApplicationServices -framework CoreGraphics
echo "focus-probe build ok"
