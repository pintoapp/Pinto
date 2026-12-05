# Pintó · Instagram (@pinto.catamarca)

Rama huérfana `instagram` del repo de Pintó. **No tiene código de la app** y nunca se mergea a `main`: un push a `main` publica la PWA y les muestra "Hay una versión nueva" a todos los teléfonos. Este contenido vive aparte.

## Cómo funciona
1. **Generar**: el agente lee `marca.md`, `calendario.md` y los últimos posts de `posts/`, y escribe `posts/AAAA-MM-DD/post.json`.
2. **Renderizar**: `node render.mjs posts/AAAA-MM-DD` genera `imagen.jpg` (1080x1350).
3. **Subir**: commit + push a esta rama. Meta descarga la imagen desde `raw.githubusercontent.com` (el repo es público).
4. **Publicar**: `python3 publicar.py posts/AAAA-MM-DD --publicar`. Sin `--publicar` solo muestra lo que haría. Al publicar, anota `publicado`, `media_id` y `permalink` en el `post.json`, que hay que commitear.

## post.json
```json
{
  "fecha": "2026-12-05",
  "tema": "Tip de uso",
  "placa": { "estilo": "oscuro", "etiqueta": "Tip", "titulo": "Tu *plan* del finde, en un toque", "texto": "Opcional, máx. 2 líneas" },
  "caption": "Primera línea con gancho...\n\nLlamada a la acción",
  "hashtags": ["#Catamarca", "#Pintó"],
  "aprobado": false
}
```
`aprobado` lo pone en `true` solo el dueño. Mientras dure la etapa de aprobación, el agente **no publica** posts con `aprobado: false`.

## Credenciales
`IG_USER_ID` e `IG_ACCESS_TOKEN` en variables de entorno o en `~/.secrets/pinto-instagram.env`. Es un token de usuario del sistema de Meta: no vence. **Nunca en el repo** (`.gitignore` ignora `*.env`).

## Requisitos
- Python 3 (solo biblioteca estándar).
- Node 20 + `npm i playwright && npx playwright install chromium` para renderizar.
