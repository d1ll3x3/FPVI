#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
mkdir -p build
url=http://127.0.0.1:8765
hangar_ready() {
  curl --noproxy '*' -fsS --max-time 1 -H 'X-FPVI-Client: hangar' "$url/launcher" 2>/dev/null | grep -q '"busy"'
}
if ! hangar_ready; then
  if ! curl --noproxy '*' -fsS --max-time 1 "$url/status" >/dev/null 2>&1; then
    setsid -f bridge/build/fpvi_bridge </dev/null >>build/hangar-service.log 2>&1
    for _ in {1..40}; do hangar_ready && break; sleep .1; done
  fi
  if ! hangar_ready; then
    notify-send FPVI "Flight service unavailable / Servicio de vuelo no disponible" || true
    exit 1
  fi
fi
exec chromium --app="$url/"
