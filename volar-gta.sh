#!/usr/bin/env bash
set -euo pipefail
root=$(dirname "$(readlink -f "$0")")
if [[ $# -gt 0 && $1 != --* ]]; then
 profile=$(realpath "$1")
 shift
else
 profile=$(python3 - <<'PY'
from pathlib import Path
import re,sys
files=[p for d in ['Descargas','Downloads'] for p in (Path.home()/d).glob('FPVI*.json') if re.fullmatch(r'FPVI(?: \(\d+\))?\.json',p.name) and p.is_file() and not p.is_symlink()]
if not files:sys.exit('Exporta el perfil FPVI desde la pestaña GTA VI o pasa su ruta como primer argumento.')
print(max(files,key=lambda p:p.stat().st_mtime))
PY
)
fi
cd "$root"

# Grupos de procesos arrancados aquí; al salir solo se cierran estos.
propios=()
vivos() {
 local g
 for g in "${propios[@]}"; do kill -0 -- "-$g" 2>/dev/null && return 0; done
 return 1
}
limpiar() {
 local g i resto=()
 # Parado desde fuera (launcher/control.py stop): el puente sigue, que es quien sirve la UI.
 if [[ -n $dejar_puente && -n $puente ]]; then
  for g in "${propios[@]}"; do [[ $g == "$puente" ]] || resto+=("$g"); done
  propios=("${resto[@]}")
 fi
 trap '' INT TERM HUP
 for g in "${propios[@]}"; do kill -TERM -- "-$g" 2>/dev/null || kill -TERM "$g" 2>/dev/null || true; done
 for ((i = 0; i < 40; i++)); do vivos || return 0; sleep .05; done
 for g in "${propios[@]}"; do kill -KILL -- "-$g" 2>/dev/null || true; done
}
trap limpiar EXIT
# Una señal pasa al piloto, que cierra la sesión antes de limpiar.
piloto= senal= pedida= puente= dejar_puente=
al_recibir() {
 [[ -n $piloto ]] || exit 130
 senal=1 pedida=1
 kill -TERM "$piloto" 2>/dev/null || true
}
trap al_recibir INT TERM HUP
# Sesión propia: Ctrl+C no los alcanza antes que al piloto y $! identifica a todo el grupo.
lanzar() {
 setsid "$@" </dev/null &
 propios+=("$!")
}

echo "Perfil seleccionado: $profile"
# launcher/control.py ya ha comprobado el puente cuando define FPVI_PUENTE_ACTIVO.
if [[ -z ${FPVI_PUENTE_ACTIVO:-} ]] && ! curl --noproxy '*' -fsS --max-time 1 http://127.0.0.1:8765/ui/menu.js >/dev/null 2>&1; then
 [[ -x bridge/build/fpvi_bridge ]] || { echo "Compila primero con ./iniciar-fpvi.sh"; exit 1; }
 lanzar bridge/build/fpvi_bridge
 puente=${propios[0]}
 sleep .4
 kill -0 "${propios[0]}" || exit 1
fi

# Optional flight audio: defaults when omitted; skip silently when disabled or script is absent.
niveles=$(python3 - "$profile" <<'PY'
import json,sys
defaults=(('volume',0.18),('motors',0.42),('wind',0.25))
try:
 with open(sys.argv[1],encoding='utf-8-sig') as f:data=json.load(f)
except (OSError,ValueError):sys.exit()
if not isinstance(data,dict):sys.exit()
audio=data.get('audio')
if audio is None:audio={}
elif not isinstance(audio,dict):sys.exit()
if audio.get('enabled') is False:sys.exit()
if 'enabled' in audio and type(audio['enabled']) is not bool:sys.exit()
vals=[]
for k,d in defaults:
 x=audio.get(k,d)
 if type(x) not in (int,float) or not 0<=x<=1:
  sys.exit('Aviso: sin sonido. audio.volume, audio.motors y audio.wind deben ser números entre 0 y 1.')
 vals.append(f'{abs(x):.4f}')
craft=data.get('craft')
blades=craft.get('blades') if isinstance(craft,dict) else None
if type(blades) is int and 2<=blades<=6:
 vals.append(str(blades))
print(*vals)
PY
) || niveles=
if [[ -n $niveles && -f audio/sonido.sh && -x audio/sonido.sh ]]; then
 read -r volumen motores viento palas <<<"$niveles"
 audio_args=(--volume "$volumen" --motors "$motores" --wind "$viento")
 [[ -z ${palas:-} ]] || audio_args+=(--blades "$palas")
 lanzar audio/sonido.sh "${audio_args[@]}"
fi

# <&0 conserva la terminal, necesaria para reiniciar con r y Enter.
python3 -B pilot/fpvi_pilot.py --profile "$profile" "$@" <&0 &
piloto=$!
while :; do
 senal= rc=0
 wait "$piloto" || rc=$?
 [[ -n $senal ]] || break  # la señal interrumpe wait: hay que esperar de nuevo
done
# El piloto sale con 0 solo si lo detienen; si la señal no ha pasado por aquí, viene de fuera.
[[ $rc != 0 || -n $pedida ]] || dejar_puente=1
exit "$rc"
