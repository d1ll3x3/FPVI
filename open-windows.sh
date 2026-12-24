#!/usr/bin/env bash
# Launches Vodka or LARP (Wine/Proton) with FPVI host and plugin staged.
# Invoked by launcher/control.py with FPVI_EXE (chosen .exe) and FPVI_FAMILIA (vodka|larp).
set -euo pipefail
root=$(dirname "$(readlink -f "$0")")
exe=${FPVI_EXE:?missing FPVI_EXE}
familia=${FPVI_FAMILIA:?missing FPVI_FAMILIA}
tecla=${FPVI_TECLA:-F4}
[[ $tecla =~ ^F([1-9]|1[0-2])$ ]] || { echo "FPVI: invalid camera key" >&2; exit 1; }
case "$familia" in vodka|larp) ;; *) echo "FPVI: unknown family" >&2; exit 1 ;; esac
[[ -f "$exe" ]] || { echo "FPVI: executable not found: $exe" >&2; exit 1; }

pick_file() {
  local f
  for f in "$@"; do
    [[ -f $f ]] && { printf '%s\n' "$f"; return 0; }
  done
  return 1
}

host=$(pick_file \
  "$root/integrations/larp/build/fpvi_host.asi" \
  "$root/plugins/$familia/fpvi_host.asi" \
  "$root/plugins/vodka/fpvi_host.asi" \
  "$root/plugins/larp/fpvi_host.asi" || true)
plugin=$(pick_file \
  "$root/integrations/vodka/build/fpvi_vodka.asi" \
  "$root/plugins/vodka/fpvi_vodka.asi" \
  "$root/plugins/larp/fpvi_vodka.asi" || true)
ini=$(pick_file \
  "$root/integrations/vodka/fpvi_vodka.ini" \
  "$root/plugins/vodka/fpvi_vodka.ini" || true)

[[ -n $host && -n $plugin ]] || { echo "FPVI: missing fpvi_host.asi or fpvi_vodka.asi (build integrations/larp and integrations/vodka)" >&2; exit 1; }

# Ensure shared runtime directory exists and is private.
export FPVI_RUNTIME_DIR="${FPVI_RUNTIME_DIR:-${XDG_RUNTIME_DIR:-/tmp/fpvi-$(id -u)}}"
mkdir -p "$FPVI_RUNTIME_DIR"
chmod 700 "$FPVI_RUNTIME_DIR" 2>/dev/null || true

stage_mods() {
  local dst=$1
  mkdir -p "$dst"
  install -m755 "$host" "$plugin" "$dst/"
  if [[ -n $ini ]]; then
    sed "s/^key=.*/key=$tecla/" "$ini" >"$dst/fpvi_vodka.ini"
  else
    printf '[fpvi]\nkey=%s\n' "$tecla" >"$dst/fpvi_vodka.ini"
  fi
}

# The 3D models: those made on this computer (tools/pack_native_models.py --glow), or else those of the package.
stage_models() {
  local src=${FPVI_MODELS_DIR:-$root/build/models} dst=$1/models f
  [[ -n ${FPVI_MODELS_DIR:-} || -n $(compgen -G "$src/*.ztyp") ]] || src=$root/plugins/vodka/models
  [[ -n $(compgen -G "$src/*.ztyp") ]] || return 0
  mkdir -p "$dst"
  for f in "$src"/*.zdr "$src"/*.ztyp; do
    cmp -s "$f" "$dst/${f##*/}" || install -m644 "$f" "$dst/"
  done
}

enable_vk_osd() {
  local vk_osd_dir="$root/integrations/vulkan-osd/build"
  if [[ ${FPVI_NO_VK_OSD:-0} != 1 && -f "$vk_osd_dir/VkLayer_FPVI_osd.json" && -f "$vk_osd_dir/libVkLayer_FPVI_osd.so" ]]; then
    case ":${VK_ADD_LAYER_PATH:-}:" in
      *":$vk_osd_dir:"*) ;;
      ::) export VK_ADD_LAYER_PATH="$vk_osd_dir" ;;
      *) export VK_ADD_LAYER_PATH="$vk_osd_dir:$VK_ADD_LAYER_PATH" ;;
    esac
    case ":${VK_INSTANCE_LAYERS:-}:" in
      *:VK_LAYER_FPVI_osd:*) ;;
      ::) export VK_INSTANCE_LAYERS="VK_LAYER_FPVI_osd" ;;
      *) export VK_INSTANCE_LAYERS="$VK_INSTANCE_LAYERS:VK_LAYER_FPVI_osd" ;;
    esac
  fi
}

carpeta=$(dirname "$exe")
oficial=${FPVI_VODKA_LAUNCHER:-$root/build/vodka-launcher}

# Auto-discover optional runner/perf directory portably (zero hardcoded host paths).
perf=${FPVI_LARP_PERF:-}
if [[ -z $perf && -n ${FPVI_LARP_PLAY:-} ]]; then
  perf=$(dirname "$FPVI_LARP_PLAY")
fi
if [[ -z $perf ]]; then
  perf=$(python3 -B - "$exe" <<'PY'
import os
import sys
from pathlib import Path

exe = Path(sys.argv[1]).resolve()
cands = list(exe.parents)
user = os.environ.get("USER") or Path.home().name
for base in (Path("/mnt"), Path("/run/media") / user, Path("/media") / user):
    if base.is_dir():
        try:
            for d in sorted(base.iterdir()):
                if d.is_dir() and "larp-perf" in d.name.lower():
                    cands.append(d)
                elif d.is_dir():
                    try:
                        for sub in sorted(d.iterdir()):
                            if sub.is_dir() and "larp-perf" in sub.name.lower():
                                cands.append(sub)
                    except OSError:
                        pass
        except OSError:
            pass
for d in cands:
    if (d / "play.sh").is_file() or (d / "proton").is_dir():
        print(d)
        break
PY
)
fi

play=${FPVI_LARP_PLAY:-${perf:+$perf/play.sh}}

# Auto-discover Proton directory if not explicitly set.
proton=${PROTON_DIR:-}
if [[ -z $proton ]]; then
  proton=$(python3 -B - "${perf:-}" <<'PY'
import os
import sys
from pathlib import Path

roots = []
if sys.argv[1]:
    roots.append(Path(sys.argv[1]) / "proton")
home = Path.home()
data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
roots.extend([
    data / "Steam/steamapps/common",
    home / ".steam/steam/steamapps/common",
    data / "Steam/compatibilitytools.d",
    home / ".steam/root/compatibilitytools.d",
    home / ".local/share/proton",
])
found = []
for r in roots:
    if not r.is_dir():
        continue
    try:
        for d in sorted(r.iterdir(), reverse=True):
            if d.is_dir() and "proton" in d.name.lower() and (d / "files/bin/wine").is_file():
                found.append(d)
    except OSError:
        continue
if found:
    print(found[0])
PY
)
fi

# Auto-discover game executable if not explicitly set.
juego=${LARP_GAME_EXE:-}
if [[ -z $juego ]]; then
  juego=$(python3 -B - <<'PY'
import os
from pathlib import Path

user = os.environ.get("USER") or Path.home().name
home = Path.home()
roots = [home / "Games", home / "Juegos"]
for base in (Path("/mnt"), Path("/run/media") / user, Path("/media") / user):
    if base.is_dir():
        try:
            for d in sorted(base.iterdir()):
                if d.is_dir():
                    roots.append(d)
                    for subname in ("juegos", "games", "Juegos", "Games"):
                        sub = d / subname
                        if sub.is_dir():
                            roots.append(sub)
        except OSError:
            pass
for r in roots:
    try:
        for p in sorted(r.glob("*/game_scarlett_master.exe")):
            if p.is_file():
                print(p)
                raise SystemExit(0)
        p = r / "game_scarlett_master.exe"
        if p.is_file():
            print(p)
            raise SystemExit(0)
    except OSError:
        continue
PY
)
fi

# 1. Official Linux Vodka launcher when available alongside a full Vodka directory.
if [[ $familia == vodka && $(basename "$exe") == vodka.exe && -x "$oficial/vodka-launcher" &&
      -d "$carpeta/shader-replace" && -n $proton && -x "$proton/files/bin/wine" &&
      -n $perf && -d "$perf/prefix/drive_c" ]]; then
  if ! cmp -s "$oficial/vodka-launcher" "$carpeta/vodka-launcher"; then
    install -m755 "$oficial/vodka-launcher" "$carpeta/vodka-launcher"
  fi
  if [[ -d "$carpeta/linux" && ! -e "$carpeta/linux.antes-fpvi" ]] &&
     ! cmp -s "$oficial/linux/run.sh" "$carpeta/linux/run.sh"; then
    cp -a "$carpeta/linux" "$carpeta/linux.antes-fpvi"
  fi
  mkdir -p "$carpeta/linux"
  for f in run.sh setup.sh common.sh; do
    cmp -s "$oficial/linux/$f" "$carpeta/linux/$f" || install -m755 "$oficial/linux/$f" "$carpeta/linux/$f"
  done
  export VODKA_RUNNER=wine WINEPREFIX="$perf/prefix" WINE="$root/launcher/wine-proton.sh"
  export FPVI_PROTON="$proton" FPVI_GPU_CACHE="$perf"
  export LARP_LINUX_DATA="$carpeta/data" LARP_LINUX_CACHE="$carpeta/cache"
  [[ -n $juego ]] && export LARP_GAME_EXE="$juego"
  if (cd "$carpeta" && bash linux/setup.sh --check >/dev/null 2>&1); then
    stage_mods "$carpeta/mods"
    stage_models "$carpeta/mods"
    enable_vk_osd
    echo "FPVI: launcher de Vodka abierto ($carpeta); pulsa Jugar en él."
    cd "$carpeta"
    if [[ ${FPVI_VODKA_RED:-0} == 1 ]]; then exec ./vodka-launcher; fi
    exec unshare -rn ./vodka-launcher
  fi
  echo "FPVI: Vodka launcher check failed (bash linux/setup.sh --check in $carpeta); falling back." >&2
fi

# 2. Auto-discovered play.sh runner if available.
if [[ -n $play && -x $play ]]; then
  mods="$root/build/solo-mods-windows"
  stage_mods "$mods"
  stage_models "$mods"
  # Remove staged copies in <exe_dir>/mods so only one host is loaded.
  rm -f "$carpeta/mods/fpvi_host.asi" "$carpeta/mods/fpvi_vodka.asi" "$carpeta/mods/fpvi_vodka.ini"
  export LARP_NO_MODS=0 LARP_SAFE_MODE=0 LARP_MODS_DIR="$mods" LARP_EXE="$exe"
  enable_vk_osd
  if [[ $familia == vodka ]]; then export LARP_BUILD=vodka; else unset LARP_BUILD; fi
  exec "$play" series-x
fi

# 3. Portable standalone Proton / Wine fallback when play.sh is absent.
wine_bin=""
if [[ -n $proton && -x "$proton/files/bin/wine" ]]; then
  export FPVI_PROTON="$proton"
  wine_bin="$root/launcher/wine-proton.sh"
elif command -v wine >/dev/null 2>&1; then
  wine_bin=$(command -v wine)
else
  echo "FPVI: no compatible Wine, Proton, or play.sh runner found." >&2
  exit 1
fi

export WINEPREFIX="${FPVI_WINEPREFIX:-$root/build/wine-prefix}"
mkdir -p "$WINEPREFIX"
export LARP_NO_MODS=0 LARP_SAFE_MODE=0
[[ -n $juego ]] && export LARP_GAME_EXE="$juego"

if [[ -w "$carpeta" || -w "$carpeta/mods" ]]; then
  stage_mods "$carpeta/mods"
  stage_models "$carpeta/mods"
else
  mods="$root/build/solo-mods-windows"
  stage_mods "$mods"
  stage_models "$mods"
  export LARP_MODS_DIR="$mods"
fi
enable_vk_osd

cd "$carpeta"
if [[ $familia == vodka && -f "$carpeta/vodka-launcher.exe" ]]; then
  echo "FPVI: launcher de Vodka abierto ($carpeta); pulsa Jugar en él."
  exec "$wine_bin" "$carpeta/vodka-launcher.exe"
fi
exec "$wine_bin" "$exe"
