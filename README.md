# Mini Vinyl Studio

An unofficial, self-hosted web application (bilingual **English / French**, dark theme) compatible with **ZURU Mini Brands Vinyl** miniature record players:

- **Stock Track Library (45 songs)**: browse, preview, and customize artwork/labels for all 45 factory tracks, plus optional alternative/uncensored overrides.
- **Custom Songs (`#46+`)**: upload local audio files or import from YouTube / YouTube Music via `yt-dlp`, trim clips with a live waveform editor, and preview authentic Tritan `TRD16` audio encoding.
- **Personal Song Library**: save imported tracks, artwork, and trim points to reuse across multiple vinyl projects.
- **SPI Flash ROM Builder (8 MB / 16 MB)**: real-time flash memory gauge supporting both the stock 8 MB chip and 16 MB (`W25Q128`) upgrades, generating full ROMs and minimal sector-diff patches.
- **1:1 Printables (PDF)**: generate print-ready mini vinyl sleeves (front + back) and Avery 5160 round vinyl center labels with custom artwork or built-in label presets.
- **Direct Flipper Zero Flashing**: flash SPI patches directly from the browser over USB using the **Web Serial API**.

> **Note**: This repository does **not** include any copyrighted audio, cover art, or factory firmware dumps. You must supply your own stock SPI flash dump from your own player.

## Quick Start with Docker

1. Download [`docker-compose.yml`](./docker-compose.yml) (or clone this repository) and start the container using the pre-built multi-arch image (`linux/amd64` & `linux/arm64`) from GitHub Container Registry:
   ```bash
   docker compose up -d
   ```
   *(To build locally from source instead, uncomment `build: .` in `docker-compose.yml` and run `docker compose up -d --build`.)*
2. Open **http://localhost:8000** in your browser and create the first account — it automatically receives **Administrator** privileges.
3. Upload your stock 8 MB SPI flash dump (`u2_dump_original.bin`) — and optionally `u2_spi_patcher.fap` — directly in **Admin → Uncensored Versions & System**, or copy them into the container volume:
   ```bash
   docker cp u2_dump_original.bin mini-vinyl-studio:/data/factory/u2_dump_original.bin
   docker cp u2_spi_patcher.fap mini-vinyl-studio:/data/flipper/u2_spi_patcher.fap
   ```

> **Web Serial (Flipper Zero)**: direct USB flashing from the browser works in **Chrome / Edge** on `http://localhost` or any domain served over **HTTPS** (e.g. behind Caddy, Traefik, or Nginx).

## Configuration (Environment Variables)

| Variable | Default | Description |
|---|---|---|
| `DATA_DIR` | `/data` (`./data` locally) | Persistent directory for SQLite DB, user library, builds, and covers |
| `SECRET_KEY` | Auto-generated in `.secret_key` | Session signing secret |
| `COOKIE_SECURE` | `0` | Set to `1` when serving behind an HTTPS reverse proxy |
| `ALLOW_REGISTRATION` | `1` | Set to `0` to disable public sign-ups after the first admin account exists |
| `MAX_UPLOAD_MB` | `100` | Maximum uploaded audio file size in MB |

> **Multi-user permissions**: Standard accounts can manage custom songs, libraries, and printable PDFs. An Administrator can grant **Flipper Zero / ROM Build** access per user in **Admin → Users**.

## Local Development

### Prerequisites

- Python 3.11+
- Node.js 20+ & `npm`
- System tools: `ffmpeg`, `lame`, `yt-dlp`, `libcairo2-dev` (or `python3-cairo`)

### Run locally

`./dev.sh` automatically creates `./backend/.venv`, installs Python and Node dependencies if missing, and launches both servers:

```bash
chmod +x dev.sh
./dev.sh
```

- Frontend (Vite): **http://localhost:5173**
- Backend API (FastAPI docs): **http://127.0.0.1:8000/docs**

All user data, imported songs, generated ROMs, and the SQLite database are stored in `./data/` (gitignored).

## Password Reset CLI

Inside the Docker container:

```bash
docker exec -it mini-vinyl-studio reset-password --list
docker exec -it mini-vinyl-studio reset-password <username> <new_password>
```

## Disclaimer

This is an unofficial, independent community project. It is **not** affiliated with, endorsed by, or sponsored by ZURU Inc. "ZURU" and "Mini Brands" are trademarks of their respective owners and are referenced solely to describe hardware compatibility.

## License

MIT — see [LICENSE](./LICENSE).
