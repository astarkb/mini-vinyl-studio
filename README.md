# Mini Vinyl Studio

An unofficial, self-hosted web application compatible with **ZURU Mini Brands Vinyl** miniature record players:

- **Factory Songs (`#1–#45`)**: browse, preview, and customize artwork/labels for all 45 built-in tracks, plus optional alternative/uncensored overrides.
- **Custom Songs (`#46+`)**: upload local audio files or import from YouTube / YouTube Music via `yt-dlp`, trim clips with a live waveform editor, and preview authentic encoded player audio.
- **Personal Song Library**: save imported tracks, artwork, and trim points to reuse across multiple vinyl projects.
- **SPI Flash ROM Builder (8 MB / 16 MB)**: real-time flash memory gauge supporting the stock 8 MB chip and 16 MB upgrades *(16 MB support is not yet tested on hardware, but should be soon)*, generating full ROMs and minimal sector-diff patches.
- **1:1 Printables (PDF)**: generate print-ready mini vinyl sleeves (front + back) and round vinyl center labels in **US Letter or A4** (Full-Sheet sticker paper, Avery 5160, Avery L7160, or Custom label sheets) with custom artwork or built-in label presets.
- **Direct Flipper Zero Integration (Web Serial)**:
  - Read and pull your stock 8 MB SPI chip backup (`u2_dump_original.bin`) directly over USB.
  - Flash minimal 4 KB sector-diff patches (`u2_patch.bin`) and verify every sector bit-for-bit.
  - Install the **Write Song App** (`Mini Brands Writer`) and **Read Song App** (`Mini Brands Reader`) onto your Flipper Zero with your project's custom songs (`#46+`) synced automatically.

> **Note**: This repository does **not** include any copyrighted audio, cover art, or factory firmware dumps. You must supply your own stock SPI flash dump read from your own player.

---

## Quick Start with Docker

1. Download [`docker-compose.yml`](./docker-compose.yml) (or clone this repository) and start the container using the pre-built multi-arch image (`linux/amd64` & `linux/arm64`) from GitHub Container Registry:
   ```bash
   docker compose up -d
   ```
   *(To build locally from source instead, uncomment `build: .` in `docker-compose.yml` and run `docker compose up -d --build`.)*
2. Open **http://localhost:8000** in your browser and create the first account — it automatically receives **Administrator** privileges.
3. In **Admin → Chip Backup**, click **Connect Flipper & Pull Backup** to read and pull your stock 8 MB SPI flash backup (`u2_dump_original.bin`) directly over USB (the bundled `u2_spi_patcher.fap` is sent automatically), upload an existing `.bin` manually, or copy it into the container volume:
   ```bash
   docker cp u2_dump_original.bin mini-vinyl-studio:/data/factory/u2_dump_original.bin
   ```

> **Web Serial (Flipper Zero)**: direct USB backup, flashing, and app installation from the browser work in **Google Chrome** or **Microsoft Edge** on `http://localhost` or any domain served over **HTTPS** (e.g. behind Caddy, Traefik, or Nginx). Make sure **qFlipper** is closed while connecting from the browser.

---

## Hardware & Flipper Zero Instructions

### 1. Opening the Player & Accessing the PCB

1. Remove the screws from the bottom of the miniature record player and lift off the base cover.
2. **Unplug the 2-pin white JST LiPo battery connector** from the PCB before touching any components with metal tools or a soldering iron.
3. Unscrew and gently lift the grey plastic motor/gearbox assembly (and the round blue `77794-NFC-V1.0` antenna coil) off the main blue circuit board (`77794-V1.2`).

![Disassembled Mini Brands Vinyl player exposing main PCB](./docs/images/player_disassembly.jpg)

### 2. Identifying & Desoldering `U2` (8 MB SPI Flash)

On the main PCB (`77794-V1.2`), locate the **8-pin SOIC-8 (208-mil) chip labeled `U2`** right next to the `SW2` slide switch and PCB mounting hole:

- **`U2` — DESOLDER THIS CHIP**: 8 MB (64 Mbit) 3.3V 25-series SPI NOR Flash (`MengXW ME25LC64AM2IG` / EON `EN25QH64A`, JEDEC ID `1C 71 17`).
- **`U1` — Keep on PCB**: 16-pin Tritan `TRSF1602C` audio microcontroller (**do not desolder**).
- **`U3` — Keep on PCB**: 16-pin 13.56 MHz NFC reader IC (**do not desolder**).

![Annotated Mini Brands Vinyl PCB showing U2 SPI flash chip to desolder](./docs/images/pcb_u2_annotated.jpg)

### 3. Flipper Zero ↔ `U2` SPI Flash Pinout

Note the circular **Pin 1 dimple** on `U2` (marked in green on the PCB photo above). Looking down at the top of the `U2` SOIC-8 package with the Pin 1 dot at the top-left:

```text
              U2 (25-Series SPI Flash, Top View)
                   ┌──────────┬──────────┐
  Flipper Pin 4 ──►│ 1  /CS   ●   VCC  8 │◄── Flipper Pin 9 (3V3)
  Flipper Pin 3 ◄──│ 2  DO      /HOLD  7 │◄── Flipper Pin 9 (3V3) *
  Flipper Pin 9 ──►│ 3  /WP       CLK  6 │◄── Flipper Pin 5 (SCK)
 Flipper Pin 18 ───│ 4  GND        DI  5 │◄── Flipper Pin 2 (MOSI)
                   └─────────────────────┘
  * Tie BOTH Pin 3 (/WP) and Pin 7 (/HOLD) to 3V3 (Flipper Pin 9) when U2 is off the PCB!
```

| `U2` Chip Pin | Signal | Flipper Zero GPIO Header | Notes |
| :---: | :--- | :--- | :--- |
| **Pin 1** *(dot)* | `/CS` (Chip Select) | **Pin 4** (`PA4` / `A4`) | Active-low chip select |
| **Pin 2** | `DO` / `IO1` (`MISO`) | **Pin 3** (`PA6` / `A6`) | Data out from flash → Flipper |
| **Pin 3** | `/WP` (Write Protect) | **Pin 9** (`3V3`) | Tie to `3.3V` to allow sector writes |
| **Pin 4** | `GND` | **Pin 18** (`GND`) | *(Pin 8 or Pin 11 on Flipper is also `GND`)* |
| **Pin 5** | `DI` / `IO0` (`MOSI`) | **Pin 2** (`PA7` / `A7`) | Data in from Flipper → flash |
| **Pin 6** | `CLK` (`SCK`) | **Pin 5** (`PB3` / `B3`) | Serial clock |
| **Pin 7** | `/HOLD` / `/RESET` | **Pin 9** (`3V3`) | **Must** be tied to `3.3V` off-board (do not leave floating) |
| **Pin 8** | `VCC` (`3.3V`) | **Pin 9** (`3V3`) | **3.3V only — NEVER connect to Flipper Pin 1 (`5V`)!** |

### 4. Step-by-Step Backup, Flashing & NFC Disc Programming

1. **Back Up Your Stock 8 MB Chip (Required Once)**:
   - Wire `U2` to the Flipper Zero GPIO header as shown above and plug the Flipper into your computer via USB (close qFlipper).
   - Open **Admin → Chip Backup** and click **Connect Flipper & Pull Backup** → **Connect Flipper & Read Chip**.
   - On the Flipper screen, check that `ID: 1C 71 17` is detected (press **UP** to re-probe if needed), then press **OK** to read all 8 MB.
   - Mini Vinyl Studio automatically pulls `/ext/u2_dump_original.bin`, verifies the MD5 hash and 47-track header, and unlocks ROM building and Flipper flashing.
2. **Build & Flash Custom Songs**:
   - Add custom songs (`#46+`) in **Vinyl Studio**, adjust trim points if desired, then open **ROM & Export** and click **Build ROM**.
   - Click **Flash Flipper** → **Connect Flipper & send**, then press **OK** on the Flipper to erase/program only the modified 4 KB sectors and verify them bit-for-bit.
   - Solder `U2` back onto the player PCB (matching the **Pin 1** orientation shown in the PCB photo above!), then reconnect the battery.
3. **Program & Read Vinyl Discs / Magic Tags via NFC**:
   - Click **Flipper NFC Apps** in **Vinyl Studio** (or scroll to **Flipper Zero NFC Disc Apps** in **ROM & Export**).
   - Click **Install Write Song App** (`Mini Brands Writer`) and/or **Install Read Song App** (`Mini Brands Reader`).
   - Both apps are installed under **Apps → NFC** on your Flipper Zero with all **45 factory songs (`#1–#45`)** plus your project's **custom songs (`#46+`)** preloaded:
     - **Mini Brands Writer**: pick a song from the list and hold a UID-changeable ("magic") NTAG213 tag (UID ending `41 89`) or an original Mini Brands vinyl disc to the back of the Flipper to write the song number to page 7.
     - **Mini Brands Reader**: hold any vinyl disc or tag to the back of the Flipper to instantly see its song number, title, and artist.

> **Don't have a Flipper Zero? (Untested alternatives)**
> - **SPI ROM Programmer**: Instead of a Flipper Zero, you can use a standard 3.3V SPI flash programmer (such as a 3.3V CH341A, XGecu T48/TL866, or similar 25-series programmer) to read your `u2_dump_original.bin` backup and flash the full `.bin` ROM image downloaded from **ROM & Export**. *(Not tested by the author.)*
> - **Smartphone NFC (Android / iPhone)**: Instead of a Flipper Zero, it should also be possible to write new song data (`00 00 00 <song_hex>` on NTAG213 page 7) to Mini Brands vinyl discs using an NFC-capable phone — **Android** (with an app supporting raw NTAG213 / MIFARE Ultralight page writes such as *NFC Tools* or *MIFARE++ Ultralight*), and potentially **iPhone** (with an iOS app that exposes raw CoreNFC NTAG213 page write commands). *(Not tested.)*

---

## Configuration (Environment Variables)

| Variable | Default | Description |
|---|---|---|
| `DATA_DIR` | `/data` (`./data` locally) | Persistent directory for SQLite DB, user library, builds, and covers |
| `SECRET_KEY` | Auto-generated in `.secret_key` | Session signing secret |
| `COOKIE_SECURE` | `0` | Set to `1` when serving behind an HTTPS reverse proxy |
| `ALLOW_REGISTRATION` | `1` | Set to `0` to disable public sign-ups after the first admin account exists |
| `MAX_UPLOAD_MB` | `100` | Maximum uploaded audio file size in MB |

> **Multi-user permissions**: Standard accounts can manage custom songs, libraries, printable PDFs, and Flipper NFC disc apps. An Administrator can grant **Flipper Zero SPI Flash / ROM Build** access per user in **Admin → Users**.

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
