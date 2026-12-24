#!/usr/bin/env bash
# Launches the official PengVIn GUI Launcher (`pengvin gui`) with FPVI Camera staged and enabled.
set -euo pipefail
root=$(dirname "$(readlink -f "$0")")
plugin=fpvi-camera

# 1. Resolve PengVIn executable portably.
bin=${PENGVIN_EXE:-}
if [[ -z $bin ]]; then
  bin=$(python3 -B "$root/launcher/builds.py" --default-pengvin 2>/dev/null || true)
fi
if [[ -z $bin ]]; then
  bin=$(command -v pengvin 2>/dev/null || true)
fi
[[ -n $bin && -x $bin ]] || { echo "FPVI: PengVIn binary not found (set PENGVIN_EXE or add a folder in Dashboard)." >&2; exit 1; }

# 2. Resolve XDG environment (preserve portable pengvin-home* installs, else standard XDG).
real_bin=$(readlink -f "$bin")
if [[ -z ${PENGVIN_HOME:-} ]]; then
  detected_home=$(python3 -B - "$real_bin" <<'PY'
import sys
from pathlib import Path

p = Path(sys.argv[1]).resolve()
for anc in p.parents:
    if anc.name.startswith("pengvin-home"):
        print(anc)
        sys.exit(0)
    for sib in ("pengvin-home-test", "pengvin-home"):
        cand = anc / sib
        if cand.is_dir():
            # Only bind sibling home when inside a build tree next to it.
            if any(part.startswith("pengvin") for part in p.relative_to(anc).parts[:-1]):
                print(cand)
                sys.exit(0)
PY
)
  if [[ -n $detected_home ]]; then
    export PENGVIN_HOME="$detected_home"
  fi
fi

if [[ -n ${PENGVIN_HOME:-} ]]; then
  export XDG_CONFIG_HOME="$PENGVIN_HOME/config"
  export XDG_DATA_HOME="$PENGVIN_HOME/data"
  export XDG_CACHE_HOME="$PENGVIN_HOME/cache"
  export XDG_STATE_HOME="$PENGVIN_HOME/state"
  mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME"
else
  export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
  export XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
fi

# 3. Read configured [title].mods path from PengVIn's config.toml, or use default.
mods_dir=$(python3 -B - "$XDG_CONFIG_HOME/PengVIn/config.toml" "$XDG_DATA_HOME/PengVIn/mods" <<'PY'
import os
import re
import sys
from pathlib import Path

cfg = Path(sys.argv[1])
default_mods = sys.argv[2]
val = None
if cfg.is_file():
    try:
        import tomllib
        data = tomllib.loads(cfg.read_text(encoding="utf-8", errors="replace"))
        t = data.get("title")
        if isinstance(t, dict) and isinstance(t.get("mods"), str) and t["mods"].strip():
            val = t["mods"].strip()
    except Exception:
        in_title = False
        for line in cfg.read_text(encoding="utf-8", errors="replace").splitlines():
            s = line.strip()
            if s.startswith("[") and s.endswith("]"):
                in_title = (s == "[title]")
                continue
            if in_title:
                m = re.match(r'^mods\s*=\s*"([^"]*)"', s)
                if m and m.group(1).strip():
                    val = m.group(1).strip()
                    break
if val:
    val = os.path.expandvars(os.path.expanduser(val))
    print(val)
else:
    print(default_mods)
PY
)

# 4. Locate compiled or packaged FPVI Camera plugin artifacts.
so=""
for cand in \
  "$root/build/pv-live/libfpvi_camera.so" \
  "$root/integrations/pengvin/build/fpvi-camera/libfpvi_camera.so" \
  "$root/integrations/pengvin/build/libfpvi_camera.so" \
  "$root/plugins/pengvin/$plugin/libfpvi_camera.so"; do
  if [[ -f $cand ]]; then
    so="$cand"
    break
  fi
done
[[ -n $so ]] || { echo "FPVI: missing libfpvi_camera.so (build integrations/pengvin first)." >&2; exit 1; }

toml=""
for cand in \
  "$root/integrations/pengvin/mod.toml" \
  "$root/plugins/pengvin/$plugin/mod.toml"; do
  if [[ -f $cand ]]; then
    toml="$cand"
    break
  fi
done

readme=""
for cand in \
  "$root/integrations/pengvin/README.md" \
  "$root/plugins/pengvin/$plugin/README.md"; do
  if [[ -f $cand ]]; then
    readme="$cand"
    break
  fi
done

# 5. Atomically stage <mods_dir>/fpvi-camera with enabled = true.
mkdir -p "$mods_dir"
stage=$(mktemp -d "$mods_dir/.fpvi-stage.XXXXXXXX")
backup=""
cleanup_stage() {
  rm -rf -- "$stage"
  if [[ -n $backup && -d $backup && ! -e "$mods_dir/$plugin" ]]; then
    mv -T "$backup" "$mods_dir/$plugin" 2>/dev/null || true
  fi
}
trap cleanup_stage EXIT

install -m755 "$so" "$stage/libfpvi_camera.so"
if [[ -n $toml ]]; then
  sed 's/^enabled[[:space:]]*=[[:space:]]*false[[:space:]]*$/enabled = true/' "$toml" >"$stage/mod.toml"
else
  cat >"$stage/mod.toml" <<'EOF'
name = "FPVI Camera"
version = "0.3.0"
author = "FPVI"
description = "FPV story mode camera - F7"
library = "libfpvi_camera.so"
enabled = true
EOF
fi
chmod 0644 "$stage/mod.toml"
if [[ -n $readme ]]; then
  install -m644 "$readme" "$stage/README.md"
fi

target="$mods_dir/$plugin"
if [[ -e $target ]]; then
  backup=$(mktemp -d "$mods_dir/.fpvi-old.XXXXXXXX")
  rmdir "$backup"
  mv -T "$target" "$backup"
fi
mv -T "$stage" "$target"
rm -rf -- "$backup"
backup=""
trap - EXIT

# The 3D models, where the plugin looks for its data: those made on this computer (tools/pack_native_models.py), or
# else those of the package. Files that are the same stay as they are.
models=${FPVI_PENGVIN_MODELS_DIR:-$root/build/models-pengvin}
[[ -n ${FPVI_PENGVIN_MODELS_DIR:-} || -n $(compgen -G "$models/*.ztyp") ]] || models=$root/plugins/pengvin/models
if [[ -n $(compgen -G "$models/*.ztyp") ]]; then
  data=$mods_dir/.pengvin/data/$plugin/models
  mkdir -p "$data"
  for f in "$models"/*.zdr "$models"/*.ztyp; do
    cmp -s "$f" "$data/${f##*/}" || install -m644 "$f" "$data/"
  done
fi

# 6. The video layer behind the camera filters. In a data folder of PengVIn's own it is always on; in the session's
# only with this variable, so that no other program loads it.
if [[ -n ${PENGVIN_HOME:-} ]]; then
  python3 -B "$root/launcher/video_layer.py" "$XDG_DATA_HOME" >/dev/null || echo "FPVI: camera filters not available" >&2
else
  python3 -B "$root/launcher/video_layer.py" "$XDG_DATA_HOME" --shared >/dev/null || echo "FPVI: camera filters not available" >&2
  export FPVI_VIDEO_LAYER=1
fi

echo "FPVI: launcher de PengVIn abierto ($bin gui); pulsa Jugar en él."
exec "$bin" gui "$@"
