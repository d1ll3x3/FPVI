#!/usr/bin/env python3
"""Instala, retira o revierte los plugins de FPVI en una carpeta larp-perf local.

Solo toca ficheros propios. No arranca ni detiene el juego. Requiere Linux y Python 3.9+.
"""
import argparse
import datetime
import fcntl
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

PAQUETE = Path(__file__).resolve().parent
ESTADO = ".fpvi-instalacion"  # en la raíz: fuera de las carpetas que exploran los cargadores
MOD = "fpvi-camera"
# Destination relative to target root -> source relative to package.
COMPONENTES = {
    "pengvin": {f"pengvin-mods/{MOD}/{n}": f"plugins/pengvin/{MOD}/{n}"
                for n in ("libfpvi_camera.so", "README.md", "mod.toml")},
    "vodka": {
        "vodka/plugins/fpvi_host.asi": "plugins/vodka/fpvi_host.asi",
        "vodka/plugins/fpvi_vodka.asi": "plugins/vodka/fpvi_vodka.asi",
        "vodka/plugins/fpvi_vodka.ini": "plugins/vodka/fpvi_vodka.ini",
    },
    "larp": {
        "mods/fpvi_host.asi": "plugins/larp/fpvi_host.asi",
        "mods/fpvi_vodka.asi": "plugins/vodka/fpvi_vodka.asi",
        "mods/fpvi_vodka.ini": "plugins/vodka/fpvi_vodka.ini",
    },
}
BASES = {"pengvin": "pengvin-mods", "vodka": "vodka", "larp": "mods"}
CONOCIDOS = {d for c in COMPONENTES.values() for d in c}
BIBLIOTECAS = {d for d in CONOCIDOS if d.endswith((".so", ".asi"))}
ENABLED = re.compile(rb"^(enabled[ \t]*=[ \t]*)(true|false)\b", re.M)


class Fallo(Exception):
    pass


def sha(datos):
    return None if datos is None else hashlib.sha256(datos).hexdigest()


def leer(ruta):
    return ruta.read_bytes() if ruta.is_file() else None


def abrir_raiz(ruta):
    raiz = Path(ruta).expanduser().resolve()
    if not raiz.is_dir():
        raise Fallo(f"--raiz must be an existing directory: {raiz}")
    return raiz


def destino(raiz, rel):
    """Ruta final; rechaza enlaces y tipos raros en cualquier nivel."""
    if rel not in CONOCIDOS:
        raise Fallo(f"ruta ajena a FPVI en el registro: {rel}")
    ruta = raiz
    partes = Path(rel).parts
    for i, parte in enumerate(partes):
        ruta = ruta / parte
        if ruta.is_symlink():
            raise Fallo(f"hay un enlace simbólico, no sigo: {ruta}")
        if ruta.exists() and not (ruta.is_file() if i == len(partes) - 1 else ruta.is_dir()):
            raise Fallo(f"tipo de fichero inesperado: {ruta}")
    return ruta


def escribir(ruta, datos, modo):
    """Reemplazo atómico. El juego abierto conserva la biblioteca antigua hasta reiniciar."""
    fd, tmp = tempfile.mkstemp(prefix=f".{ruta.name}.", suffix=".tmp", dir=ruta.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(datos)
            f.flush()
            os.fchmod(f.fileno(), modo)
            os.fsync(f.fileno())
        os.replace(tmp, ruta)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    fd = os.open(ruta.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class Registro:
    """Historial de operaciones y copias en RAIZ/.fpvi-instalacion."""

    def __init__(self, raiz, crear):
        self.raiz, self.dir, self.cerrojo = raiz, raiz / ESTADO, None
        if self.dir.is_symlink():
            raise Fallo(f"{self.dir} es un enlace simbólico")
        if crear:
            self.dir.mkdir(mode=0o700, exist_ok=True)
        if self.dir.is_dir():
            self.cerrojo = open(self.dir / "cerrojo", "a")
            try:
                fcntl.flock(self.cerrojo, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Fallo("hay otra instalación de FPVI en curso") from None
        datos = leer(self.dir / "historial.json")
        self.ops = json.loads(datos)["operaciones"] if datos else []

    def guardar(self):
        texto = json.dumps({"operaciones": self.ops}, ensure_ascii=False, indent=1)
        escribir(self.dir / "historial.json", texto.encode(), 0o600)

    def vigentes(self):
        return [o for o in self.ops if o["estado"] != "revertida"]

    def propios(self):
        """{ruta: sha} de lo que FPVI tiene instalado ahora."""
        propios = {}
        for op in self.vigentes():
            for rel, c in op["cambios"].items():
                propios[rel] = c["despues"]
        return {r: s for r, s in propios.items() if s}

    def sin_pendientes(self):
        if any(o["estado"] == "en_curso" for o in self.ops):
            raise Fallo("la operación anterior quedó a medias: ejecuta rollback primero")

    def aplicar(self, tipo, version, nuevos):
        """nuevos: {ruta: bytes, o None para retirar}. Todo o nada."""
        ident = f"{datetime.datetime.now():%Y%m%d-%H%M%S-%f}"
        copias = self.dir / "copias" / ident
        cambios = {}
        for rel, datos in nuevos.items():
            ruta = destino(self.raiz, rel)
            antes = leer(ruta)
            cambios[rel] = {"antes": sha(antes), "despues": sha(datos),
                            "modo": ruta.stat().st_mode & 0o777 if antes is not None else None}
            if antes is not None:
                copia = copias / rel
                copia.parent.mkdir(parents=True, exist_ok=True)
                escribir(copia, antes, 0o600)
        carpetas = [str(p) for p in dict.fromkeys(Path(r).parent for r, d in nuevos.items() if d is not None)
                    if not (self.raiz / p).exists()]
        op = {"id": ident, "tipo": tipo, "version": version, "estado": "en_curso",
              "cambios": cambios, "carpetas": carpetas}
        self.ops.append(op)
        self.guardar()  # antes de tocar nada: un corte se arregla con rollback
        try:
            for c in carpetas:
                (self.raiz / c).mkdir(mode=0o755, exist_ok=True)
            for rel, datos in nuevos.items():
                ruta = destino(self.raiz, rel)
                if sha(leer(ruta)) != cambios[rel]["antes"]:
                    raise Fallo(f"{ruta} cambió durante la operación")
                if datos is None:
                    ruta.unlink()
                elif cambios[rel]["antes"] != cambios[rel]["despues"]:
                    escribir(ruta, datos, 0o755 if rel in BIBLIOTECAS else 0o644)
            op["estado"] = "hecha"
            self.guardar()
        except BaseException:
            op["estado"] = "en_curso"
            self.revertir(op)
            raise
        return op

    def revertir(self, op, forzar=False):
        plan, tocados = [], []
        for rel, c in op["cambios"].items():
            ruta = destino(self.raiz, rel)
            ahora = leer(ruta)
            if sha(ahora) == c["antes"]:
                continue
            antes = None
            if c["antes"]:
                antes = leer(self.dir / "copias" / op["id"] / rel)
                if sha(antes) != c["antes"]:
                    raise Fallo(f"la copia de {rel} falta o está dañada; no he cambiado nada")
            if sha(ahora) != c["despues"]:
                tocados.append(rel)
            plan.append((rel, ruta, ahora, antes, c))
        if tocados and not forzar:
            raise Fallo("modificados después de instalar: " + ", ".join(tocados) +
                        "\nNo he cambiado nada. Con --forzar se guarda una copia y se revierten.")
        for rel, ruta, ahora, antes, c in plan:
            if rel in tocados and ahora is not None:
                aparte = self.dir / "copias" / op["id"] / "modificados" / rel
                aparte.parent.mkdir(parents=True, exist_ok=True)
                escribir(aparte, ahora, 0o600)
            if antes is None:
                ruta.unlink(missing_ok=True)
            else:
                ruta.parent.mkdir(parents=True, exist_ok=True)
                escribir(ruta, antes, c["modo"])
        for c in op["carpetas"]:
            quitar_vacia(self.raiz / c)
        op["estado"] = "revertida"
        self.guardar()
        return [rel for rel, *_ in plan]


def quitar_vacia(carpeta):
    try:
        carpeta.rmdir()
    except OSError:
        pass  # ya no está, o contiene ficheros de otros


def en_uso(raiz):
    """Bibliotecas de FPVI cargadas por algún proceso del usuario (solo lectura de /proc)."""
    rutas = {str(raiz / r): r for r in BIBLIOTECAS}
    usadas = set()
    for mapas in Path("/proc").glob("[0-9]*/maps"):
        try:
            texto = mapas.read_text(errors="replace")
        except OSError:
            continue
        usadas.update(r for ruta, r in rutas.items() if ruta in texto)
    return usadas


def cargar_paquete():
    datos = leer(PAQUETE / "MANIFIESTO.json")
    if datos is None:
        raise Fallo("falta MANIFIESTO.json: usa el instalar.py del paquete generado por preparar.py")
    return json.loads(datos)


def del_paquete(manif, origen):
    datos = leer(PAQUETE / origen)
    if datos is None or sha(datos) != manif["ficheros"].get(origen):
        raise Fallo(f"paquete dañado: {origen}")
    return datos


def comprobar_nombres(raiz, componente, contenido):
    """Validate library and manifest signatures for each target component."""
    if componente == "vodka":
        datos = contenido["vodka/plugins/fpvi_vodka.asi"]
        if datos[:2] != b"MZ" or b"vise_plugin_init" not in datos:
            raise Fallo("fpvi_vodka.asi is not a VISE plugin")
        host = contenido["vodka/plugins/fpvi_host.asi"]
        if host[:2] != b"MZ" or b"fpvi" not in host:
            raise Fallo("fpvi_host.asi is not the FPVI host plugin")
        return
    if componente == "larp":
        datos = contenido["mods/fpvi_vodka.asi"]
        if datos[:2] != b"MZ" or b"vise_plugin_init" not in datos:
            raise Fallo("fpvi_vodka.asi is not a VISE plugin")
        host = contenido["mods/fpvi_host.asi"]
        if host[:2] != b"MZ" or b"fpvi" not in host:
            raise Fallo("fpvi_host.asi is not the FPVI host plugin")
        return
    base = f"pengvin-mods/{MOD}"
    datos = contenido[f"{base}/libfpvi_camera.so"]
    if datos[:5] != b"\x7fELF\x02" or b"pengvin_mod_entry" not in datos:
        raise Fallo("libfpvi_camera.so no es un mod PengVIn")
    en_destino = leer(destino(raiz, f"{base}/mod.toml"))
    for toml, donde in ((contenido[f"{base}/mod.toml"], "paquete"), (en_destino, "destino")):
        if toml is None:
            continue
        for clave, valor in ((b"name", b"FPVI Camera"), (b"library", b"libfpvi_camera.so")):
            if not re.search(rb'^' + clave + rb'\s*=\s*"' + re.escape(valor) + rb'"', toml, re.M):
                raise Fallo(f"el mod.toml del {donde} no es de FPVI (campo {clave.decode()})")
    if en_destino is None and (raiz / base).is_dir() and any((raiz / base).iterdir()):
        raise Fallo(f"{raiz / base} existe sin mod.toml: revísala antes de instalar")


def instalar(raiz, componentes, simular):
    manif = cargar_paquete()
    reg = Registro(raiz, crear=False)
    reg.sin_pendientes()
    propios, nuevos = reg.propios(), {}
    for comp in componentes:
        if not (raiz / BASES[comp]).is_dir():
            raise Fallo(f"falta {raiz / BASES[comp]}; elige otro componente con --solo")
        contenido = {d: del_paquete(manif, o) for d, o in COMPONENTES[comp].items()}
        comprobar_nombres(raiz, comp, contenido)
        for rel, datos in contenido.items():
            actual = leer(destino(raiz, rel))
            if actual is not None and rel.endswith("mod.toml"):
                m = ENABLED.search(actual)  # conserva la activación elegida
                if m:
                    datos = ENABLED.sub(lambda n: n[1] + m[2], datos, count=1)
            if rel.endswith(".ini") and actual is not None and sha(actual) not in (sha(datos), propios.get(rel)):
                print(f"conservo tu {rel}")
                continue
            nuevos[rel] = datos
    if all(sha(leer(raiz / r)) == sha(d) == propios.get(r) for r, d in nuevos.items()):
        print("ya está instalado y al día")
        return
    for rel, datos in nuevos.items():
        actual = leer(raiz / rel)
        print(f"{'nuevo     ' if actual is None else 'igual     ' if actual == datos else 'reemplazar'} {raiz / rel}")
    for aviso in manif["avisos"]:
        print(f"AVISO del paquete: {aviso}")
    usadas = en_uso(raiz)
    if simular:
        print("simulación: no he cambiado nada")
    else:
        op = Registro(raiz, crear=True) if reg.cerrojo is None else reg
        op.aplicar("instalar", manif["version"], nuevos)
        print(f"instalado fpvi {manif['version']}")
    avisar_reinicio(usadas & set(nuevos))
    if "pengvin" in componentes:
        print("PengVIn: activa «FPVI Camera» en Launcher > Mods si no lo está, y arranca con mods habilitados.")
    if "vodka" in componentes:
        print("Vodka: necesita VISE para Windows (no incluido); sin él, el plugin no hace nada.")


def avisar_reinicio(usadas):
    if usadas:
        print(f"JUEGO ABIERTO con {', '.join(sorted(usadas))}: sigue la versión antigua hasta que lo reinicies.")


def desinstalar(raiz, componentes, simular):
    reg = Registro(raiz, crear=False)
    reg.sin_pendientes()
    quitar = {}
    elegidos = {d for c in componentes for d in COMPONENTES[c]}
    for rel, esperado in reg.propios().items():
        if rel not in elegidos:
            continue
        ruta = destino(raiz, rel)
        actual = sha(leer(ruta))
        if actual == esperado:
            quitar[rel] = None
            print(f"retirar    {ruta}")
        elif actual:
            print(f"conservo   {ruta} (modificado después de instalar)")
    if not quitar:
        print("no hay ficheros registrados que retirar (si los copiaste a mano, instala primero para registrarlos)")
        return
    usadas = en_uso(raiz) & set(quitar)
    if simular:
        print("simulación: no he cambiado nada")
        return
    creadas = {c for o in reg.vigentes() for c in o["carpetas"]}
    reg.aplicar("desinstalar", None, quitar)
    for carpeta in {str(Path(r).parent) for r in quitar}:
        if carpeta in creadas or Path(carpeta).name == MOD:
            quitar_vacia(raiz / carpeta)
    print(f"retirado; las copias siguen en {reg.dir} (rollback lo deshace)")
    avisar_reinicio(usadas)


def rollback(raiz, forzar):
    reg = Registro(raiz, crear=False)
    if not reg.vigentes():
        raise Fallo("no hay operaciones que revertir")
    op = reg.vigentes()[-1]
    usadas = en_uso(raiz)
    hechos = reg.revertir(op, forzar)
    print(f"revertida la operación {op['tipo']} {op['id']}: {', '.join(hechos) or 'sin cambios en disco'}")
    avisar_reinicio(usadas & set(hechos))


def estado(raiz):
    reg = Registro(raiz, crear=False)
    for op in reg.ops:
        print(f"{op['id']}  {op['tipo']:<11} {op['estado']:<9} {op['version'] or ''}")
    usadas = en_uso(raiz)
    for rel, esperado in reg.propios().items():
        actual = sha(leer(destino(raiz, rel)))
        print(f"{'bien' if actual == esperado else 'falta' if actual is None else 'modificado':<10} {rel}"
              + (" (cargado por un proceso)" if rel in usadas else ""))
    if not reg.propios():
        print("FPVI no está registrado aquí")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("orden", choices=("instalar", "desinstalar", "rollback", "estado"))
    p.add_argument("--raiz", required=True, help="ruta de tu carpeta larp-perf")
    p.add_argument("--solo", choices=sorted(COMPONENTES), help="un solo plugin (por defecto, los dos)")
    p.add_argument("--simular", action="store_true", help="instalar/desinstalar: muestra el plan sin cambiar nada")
    p.add_argument("--forzar", action="store_true", help="rollback: revierte también ficheros modificados")
    a = p.parse_args()
    if a.simular and a.orden not in ("instalar", "desinstalar"):
        p.error("--simular solo vale con instalar y desinstalar")
    if a.solo and a.orden not in ("instalar", "desinstalar"):
        p.error("--solo solo vale con instalar y desinstalar")
    if a.forzar and a.orden != "rollback":
        p.error("--forzar solo vale con rollback")
    comps = [a.solo] if a.solo else list(COMPONENTES)
    try:
        raiz = abrir_raiz(a.raiz)
        if a.orden == "instalar":
            instalar(raiz, comps, a.simular)
        elif a.orden == "desinstalar":
            desinstalar(raiz, comps, a.simular)
        elif a.orden == "rollback":
            rollback(raiz, a.forzar)
        else:
            estado(raiz)
    except (Fallo, OSError, ValueError, KeyError) as e:
        sys.exit(f"error: {e}")


if __name__ == "__main__":
    main()
