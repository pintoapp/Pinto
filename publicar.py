#!/usr/bin/env python3
"""Publica posts/<fecha>/ en Instagram (@pinto.catamarca) con la Graph API.

Uso:
  python3 publicar.py posts/2026-12-05            # solo muestra lo que publicaría
  python3 publicar.py posts/2026-12-05 --publicar # publica de verdad

Credenciales: variables de entorno IG_USER_ID e IG_ACCESS_TOKEN, o el archivo
~/.secrets/pinto-instagram.env. Nunca van en el repo.

La imagen tiene que estar YA pusheada a la rama `instagram`: Meta la descarga
desde raw.githubusercontent.com, no desde esta máquina.
"""
import json, os, sys, time, urllib.parse, urllib.request, urllib.error
from pathlib import Path

GRAPH = "https://graph.facebook.com/v23.0"
RAW = "https://raw.githubusercontent.com/NahuFigueroa97/Pinto/instagram"


def credenciales():
    env = Path.home() / ".secrets" / "pinto-instagram.env"
    if env.exists():
        for linea in env.read_text().splitlines():
            if "=" in linea and not linea.startswith("#"):
                k, v = linea.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())
    try:
        return os.environ["IG_USER_ID"], os.environ["IG_ACCESS_TOKEN"]
    except KeyError as e:
        sys.exit(f"Falta la variable {e}")


def api(metodo, ruta, token, **params):
    params["access_token"] = token
    data = urllib.parse.urlencode(params).encode()
    url = f"{GRAPH}/{ruta}"
    req = urllib.request.Request(url, data=data) if metodo == "POST" else urllib.request.Request(f"{url}?{data.decode()}")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"Error de Meta ({e.code}): {e.read().decode()}")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    carpeta = Path(sys.argv[1])
    publicar = "--publicar" in sys.argv
    post = json.loads((carpeta / "post.json").read_text())
    if post.get("publicado"):
        sys.exit(f"Ya publicado: {post['publicado']}")

    caption = post["caption"].strip()
    if post.get("hashtags"):
        caption += "\n\n" + " ".join(post["hashtags"])
    url = f"{RAW}/{carpeta.as_posix()}/imagen.jpg"

    print(f"Imagen:  {url}\nCaption ({len(caption)} car.):\n{caption}\n")
    if len(caption) > 2200 or len(post.get("hashtags", [])) > 30:
        sys.exit("Instagram admite hasta 2200 caracteres y 30 hashtags")
    if not publicar:
        print("Modo prueba: no se publicó nada. Agregá --publicar para publicar.")
        return

    ig_user, token = credenciales()
    contenedor = api("POST", f"{ig_user}/media", token, image_url=url, caption=caption)["id"]
    for _ in range(30):  # Meta procesa la imagen antes de dejar publicarla
        estado = api("GET", contenedor, token, fields="status_code")["status_code"]
        if estado == "FINISHED":
            break
        if estado in ("ERROR", "EXPIRED"):
            sys.exit(f"Meta rechazó la imagen: {estado}")
        time.sleep(5)
    media = api("POST", f"{ig_user}/media_publish", token, creation_id=contenedor)["id"]
    link = api("GET", media, token, fields="permalink").get("permalink", "")

    post["publicado"] = time.strftime("%Y-%m-%d %H:%M")
    post["media_id"], post["permalink"] = media, link
    (carpeta / "post.json").write_text(json.dumps(post, ensure_ascii=False, indent=2) + "\n")
    print(f"PUBLICADO: {link}")


if __name__ == "__main__":
    main()
