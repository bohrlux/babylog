<div align="center">

<img src="./docs/assets/hero-banner.png" alt="BabyLog warm storybook illustration banner" width="100%" />

<br />

<h1>
  <img src="./public/favicon.svg" alt="BabyLog rocking horse logo" width="34" height="34" align="absmiddle" />
  &nbsp;BabyLog
</h1>

<p><strong>An open-source, self-hosted baby daily log built from a dad's perspective</strong></p>
<p>Keep feeding, sleep, care, health, vaccines, and growth charts right at home—log in 3 seconds with one hand, explore multi-dimensional insights with Excel export, stay easy on the eyes day and night, with zero cloud dependency.</p>

<p>
  <a href="https://github.com/nt1r/babylog/actions/workflows/ci.yml"><img src="https://github.com/nt1r/babylog/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/nt1r/babylog/releases"><img src="https://img.shields.io/github/v/release/nt1r/babylog?include_prereleases&label=Release" alt="Release" /></a>
  <a href="https://github.com/nt1r/babylog/pkgs/container/babylog"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fnt1r%2Fbabylog-247568?logo=docker&logoColor=white" alt="GHCR" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/nt1r/babylog?color=4c8c7e" alt="License" /></a>
</p>

<p>
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

<p>
  <a href="#screenshots">Screenshots</a> ·
  <a href="#key-features">Key Features</a> ·
  <a href="#quick-self-hosting">Self-Hosting</a> ·
  <a href="#advanced-operations-and-reverse-proxy">Proxy &amp; Backups</a> ·
  <a href="#local-development-and-building-from-source">Local Dev</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

</div>

---

## Why BabyLog?

At 2 a.m., holding your just-fed baby in one arm while trying to jot down "Formula 140 ml" with the other, the last thing you want is a blinding white modal, splash ads, or a cluttered form—and you certainly don't want your baby's daily feedings, diapers, temperatures, and growth records uploaded to an unknown commercial cloud.

**BabyLog** was built for that exact moment:

- **Just for your family**: No open registration, no ads, and no telemetry. Deploy it lightly on your own NAS or home server—all family data stays local and can be exported to Excel anytime.
- **Crafted for real-life parenting**: A warm cream and sage-green storybook palette paired with an eye-friendly late-night dark theme, home-screen PWA installation, Smart Defaults, Batch Backfill, and a one-handed mobile bottom sheet so you can pull out your phone and log a Daily Record in 3 seconds.

> [!NOTE]
> **Language & Localization Notice**: The BabyLog web interface, screenshots below, and interactive prompts in `scripts/install.sh` are currently in **Simplified Chinese**. The built-in free **NIP Vaccine** schedule follows China's National Immunization Program, while custom vaccination schedules are supported alongside optional vaccine templates.

---

## Screenshots

### Day & Night Desktop Dashboard

By day, BabyLog presents a calm **warm cream + sage-green** storybook canvas; at night, switch with one click into a low-glare **deep forest slate eye-care theme** (with system-theme sync). The sidebar supports switching across multiple Baby Profiles and category workspaces, while the header provides a `⌘K` command palette and one-click logging. The home Dashboard brings together today's Feeding, Sleep, Care, and Health Observation summaries, upcoming vaccine alerts with 48-hour post-vaccination temperature monitoring reminders, one-tap quick logging and Batch Backfill shortcuts, 7/30-day trend charts (linking straight to multi-dimensional Insights), and the full-day Care Rhythm.

<p align="center">
  <img src="./docs/assets/dashboard-light.png" alt="BabyLog desktop light dashboard" width="100%" />
  <br />
  <sub>☀️ <strong>Light Mode</strong> — Warm cream paper canvas, multi-baby switcher, upcoming vaccine alerts, one-tap logging, and soft category accents</sub>
</p>

<br />

<p align="center">
  <img src="./docs/assets/dashboard-dark.png" alt="BabyLog desktop dark eye-care dashboard" width="100%" />
  <br />
  <sub>🌙 <strong>Dark Eye-Care Mode</strong> — Calibrated low-glare contrast for late-night feedings, crisp and comfortable in dim rooms</sub>
</p>

### Multi-Dimensional Insights & Multi-Sheet Excel Export

The dedicated **Insights** workspace lets you switch between **7 / 14 / 30 / 90 days** to inspect daily averages and long-term patterns: milk intake breakdown (formula vs. bottle-fed breast milk), direct breastfeeding duration and left/right balance, daytime nap vs. nighttime sleep continuity, diaper wet/dirty frequency, and temperature/medicine trends. Every chart supports **one-click high-resolution PNG export**, and the export drawer in the top-right corner generates a **multi-sheet Excel (`.xlsx`) workbook**—complete with a "Daily Summary" sheet and per-category detail sheets—for any preset or custom date range (up to 366 days) and chosen categories.

<p align="center">
  <img src="./docs/assets/insights-light.png" alt="BabyLog multi-dimensional Insights workspace: period daily averages, daily milk intake breakdown, day/night sleep structure, and diaper trends" width="100%" />
  <br />
  <sub>📊 <strong>Multi-Dimensional Insights</strong> — 7/14/30/90-day switching, milk/sleep/diaper trend breakdowns, and one-click HD PNG chart export</sub>
</p>

<br />

<p align="center">
  <img src="./docs/assets/export-excel-light.png" alt="BabyLog multi-sheet Excel export drawer" width="100%" />
  <br />
  <sub>📤 <strong>Multi-Sheet Excel Export</strong> — Pick preset or custom date ranges and care categories to export a workbook with "Daily Summary" and per-category detail sheets</sub>
</p>

### Feeding & Care Batch Backfill

When parenting gets too hectic for real-time logging—or when transcribing notes from a paper logbook—open the **Batch Backfill** drawer with one tap. Record direct breastfeeding, bottle-fed breast milk, formula, and pee/poop at the same timestamp in one go (selecting both pee and poop automatically merges into a single diaper Care entry, while blank fields are skipped). Clicking "Save & Continue" keeps the date sticky and offers `-3h / -2h / +2h / +3h` quick timestamp shifts, while the header tracks every batch logged in the current session with one-click undo.

<p align="center">
  <img src="./docs/assets/batch-backfill-light.png" alt="BabyLog Feeding and Care Batch Backfill drawer" width="100%" />
  <br />
  <sub>📋 <strong>Feeding &amp; Care Batch Backfill</strong> — Log multiple co-occurring items at one timestamp, jump to the next interval, preview live entry counts, and undo within the session</sub>
</p>

### Vaccination Schedule & WHO Growth Charts

BabyLog automatically generates a **Vaccination Schedule** anchored to your baby's birth date using China's National Immunization Program (NIP) baseline, paired with built-in Optional Vaccine templates and custom Vaccine Doses. It provides calendar and age-timeline views, remembers your default clinic, supports bulk completion/scheduling, and exports `.ics` calendar files. The dedicated **Growth** workspace tracks weight, height, head circumference, and teething milestones, automatically computing interval gains and overlaying **WHO Child Growth Standards percentile curves (P3–P97 & P50 median)** with one-click HD PNG export.

<p align="center">
  <img src="./docs/assets/vaccines-light.png" alt="BabyLog Vaccination Schedule calendar and age timeline" width="100%" />
  <br />
  <sub>💉 <strong>Vaccination Schedule</strong> — Calendar view, next-dose countdown &amp; one-click completion, NIP/optional progress tracking, and <code>.ics</code> calendar export</sub>
</p>

<br />

<p align="center">
  <img src="./docs/assets/growth-who-light.png" alt="BabyLog Growth overview and WHO percentile curves" width="100%" />
  <br />
  <sub>📏 <strong>WHO Growth Charts</strong> — Switch between weight, height, and head circumference, inspect interval gains, overlay WHO percentiles, and save HD charts</sub>
</p>

### Multi-User Isolation & Multi-Baby Management

Designed for private family self-hosting with no open registration. The **Administrator** can create, disable, or reset isolated household **Users** right from the web User Management view. Each User can manage up to **10 Baby Profiles** and switch between them seamlessly from the header or sidebar. Every household's data is strictly isolated—even the Administrator cannot view another User's Baby Profiles or Daily Records.

<p align="center">
  <img src="./docs/assets/admin-users-light.png" alt="BabyLog Administrator user management and multi-user isolation screen" width="100%" />
  <br />
  <sub>👨‍👩‍👧‍👦 <strong>Multi-User &amp; Multi-Baby Isolation</strong> — Household User lifecycle management (Active / Password Reset Required / Disabled) with strict cross-household privacy isolation</sub>
</p>

### Mobile PWA · 3-Second Logging, Growth & Vaccines

Add BabyLog to your iOS or Android home screen for a native-like full-screen experience (see the [Mobile PWA Install Guide (Chinese)](./docs/mobile-install-guide.md)), complete with safe-area insets and thumb-friendly bottom navigation. Switch Baby Profiles at the top, tap the center `+` button to raise the **bottom sheet** prefilled with Smart Defaults (frequent milk volume, alternating breastfeeding side, and quick time offsets), and access full Insights, WHO Growth Charts, vaccination calendars, and multi-baby profile management in dark mode right from your phone.

<p align="center">
  <img src="./docs/assets/mobile-showcase.png" alt="BabyLog mobile trio: mobile Dashboard, one-handed quick entry bottom sheet, and categorized Daily Record list" width="100%" />
  <br />
  <sub>📱 <strong>Mobile Showcase · 3-Second Daily Logging</strong> — Multi-baby switcher &amp; live Dashboard · One-handed Smart Defaults bottom sheet · Categorized list with Daily Summaries</sub>
</p>

<br />

<p align="center">
  <img src="./docs/assets/mobile-showcase-more.png" alt="BabyLog mobile trio: WHO Growth Charts, Vaccination Schedule calendar, and dark-mode multi-baby profile management" width="100%" />
  <br />
  <sub>📱 <strong>Mobile Showcase · Growth, Vaccines &amp; Night Mode</strong> — WHO percentile Growth Charts · Vaccination calendar &amp; reminders · Eye-care dark-mode Baby Profile management</sub>
</p>

---

## Key Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🍼 3-Second One-Handed Logging &amp; Batch Backfill</h3>
      <p>Covers <strong>Feeding</strong> (direct breastfeeding, bottle-fed breast milk, formula, solid food), <strong>Sleep</strong> (daytime naps &amp; nighttime sleep with automatic midnight splitting), <strong>Care</strong> (diaper details/color, baths, custom care), and <strong>Health</strong> (temperature &amp; medicine). Remembers habitual milk volumes, breastfeeding side, and regular medicines; supports atomic <strong>Batch Backfill</strong> for co-occurring feeding and diaper entries with continuous progression and one-click undo.</p>
    </td>
    <td width="50%" valign="top">
      <h3>📊 Daily Log, Insights &amp; Dashboard</h3>
      <p>The home Dashboard shows baby age, time since last feeding/diaper change, and today's totals at a glance. The dedicated read-only <strong>Daily Log</strong> workspace (<code>/daily</code>) lets you review every event of a day—or up to 90 days—in one place with a mobile week strip, dot-marked calendar, cross-midnight sleep splits, and multi-select category filters, while <strong>Insights</strong> visualizes <strong>7 / 14 / 30 / 90-day</strong> multi-dimensional trends.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📏 Growth &amp; WHO Percentile Curves</h3>
      <p>Track weight, height, head circumference, and teething milestones in the dedicated <strong>Growth</strong> workspace. Automatically computes gains since the previous measurement, hints at the next expected tooth, and overlays <strong>WHO Child Growth Standards (P3–P97 / P50)</strong> for clear progress tracking.</p>
    </td>
    <td width="50%" valign="top">
      <h3>💉 Vaccination Schedule &amp; Smart Reminders</h3>
      <p>Auto-generates China's free <strong>NIP Vaccine</strong> schedule from the baby's birth date, alongside built-in Optional Vaccine templates and custom Vaccine Doses. Remembers your default clinic, suggests alternating injection sites, offers calendar and age-timeline views, supports bulk completion/scheduling, due alerts, 48-hour post-vaccine temperature reminders, and <code>.ics</code> export.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📤 HD Chart Export &amp; Multi-Sheet Excel</h3>
      <p>Save any Insights chart or WHO Growth curve as a <strong>high-resolution PNG</strong> (complete with baby age and date range) to share with family or pediatricians. Export <strong>multi-sheet Excel (<code>.xlsx</code>) workbooks</strong> for preset or custom ranges (up to 366 days) and selected categories, including a "Daily Summary" sheet and per-category details.</p>
    </td>
    <td width="50%" valign="top">
      <h3>👨‍👩‍👧‍👦 Multi-User Isolation · Eye-Care Self-Hosting</h3>
      <p>No open registration—create isolated household <strong>Users</strong> with up to 10 <strong>Baby Profiles</strong> each and strict cross-household data isolation. Comes with light storybook and late-night dark themes, mobile home-screen PWA support, and a desktop <code>⌘K</code> command palette—everything stays on your own hardware.</p>
    </td>
  </tr>
</table>

---

## Quick Self-Hosting

### One-Line Install / Upgrade Script (Recommended)

Requires **Docker Engine** and **Docker Compose v2** on the host. The script fetches the official [compose.yaml](./compose.yaml) from `main` along with prebuilt multi-arch images (`linux/amd64`, `linux/arm64`), guides you through directory and port setup, and interactively initializes the Administrator password without writing plaintext password files to the host (interactive prompts are currently in Simplified Chinese):

```sh
curl -fsSL https://raw.githubusercontent.com/nt1r/babylog/main/scripts/install.sh | sh
```

Common flags and in-place upgrades:

```sh
# Upgrade in place to the latest release (preserves existing data volume and .env)
curl -fsSL https://raw.githubusercontent.com/nt1r/babylog/main/scripts/install.sh | sh -s -- --upgrade

# Customize install directory, version, bind address, or port (use --bind 0.0.0.0 for direct LAN access)
curl -fsSL https://raw.githubusercontent.com/nt1r/babylog/main/scripts/install.sh | sh -s -- \
  --dir /opt/babylog --version v0.1.0 --bind 127.0.0.1 --port 21115
```

> To audit the script before running it, download it first or fetch the release-pinned `install.sh` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/nt1r/babylog/releases) and verify the checksum.

<details>
<summary><strong>Option 2: Manual Docker Compose Deployment</strong></summary>

<br />

```bash
mkdir -p /opt/babylog && cd /opt/babylog
curl -fsSLO https://raw.githubusercontent.com/nt1r/babylog/main/compose.yaml

# 1. Pull the prebuilt image
docker compose pull

# 2. First-time setup: interactively initialize the Administrator (12–1024 chars, no plaintext file written to host)
read -rsp "Enter BabyLog admin password: " BABYLOG_PASS; echo
printf '%s\n' "$BABYLOG_PASS" | docker compose run --rm -T --no-deps --entrypoint sh babylog -c '
  set -eu
  umask 077
  trap "rm -f /tmp/babylog-init.pass" EXIT
  cat > /tmp/babylog-init.pass
  /usr/local/bin/babylog admin init --password-file /tmp/babylog-init.pass --username admin
'
unset BABYLOG_PASS

# 3. Start the service
docker compose up -d
```

The SQLite database persists in the named Docker volume `babylog_data` (mounted at `/data` inside the container, owned by UID `1000`). Create a `.env` file in the same directory to override defaults:

```dotenv
BABYLOG_IMAGE=ghcr.io/nt1r/babylog
BABYLOG_VERSION=latest
BABYLOG_BIND=127.0.0.1
BABYLOG_PORT=21115
# Set to true behind an HTTPS reverse proxy so the app sets the Secure flag on session cookies directly
BABYLOG_COOKIE_SECURE=false
```

The official [compose.yaml](./compose.yaml) sets `pull_policy: always` and `stop_grace_period: 15s`. When tracking `latest` (default), update to the newest release with a single command that pulls the image, recreates the container gracefully, and waits for the health check (your SQLite data volume is preserved and migrated automatically):

```bash
docker compose up -d --force-recreate --wait

# Verify the running version (logged on startup and printed by the CLI)
docker compose logs --tail=20 babylog
docker compose exec babylog babylog version

# Optional: clean up dangling old images after upgrading
docker image prune -f
```

> If a release also updates the official `compose.yaml` template, run `install.sh --upgrade` above to sync the template and upgrade in one step.

</details>

<details>
<summary><strong>Option 3: Single Binary from GitHub Releases (No Docker)</strong></summary>

<br />

Download the archive for your platform (`linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`) along with `SHA256SUMS.txt` from [GitHub Releases](https://github.com/nt1r/babylog/releases):

```bash
# Verify checksum and extract (on macOS, use: shasum -a 256 -c --ignore-missing SHA256SUMS.txt)
sha256sum -c --ignore-missing SHA256SUMS.txt
tar -xzf babylog_v0.1.0_linux_amd64.tar.gz

# Check version
./babylog version

# Initialize Administrator (place PASSWORD_FILE in a secure directory with 0600 permissions; 12–1024 chars)
BABYLOG_DATA_DIR=/var/lib/babylog ./babylog admin init --password-file /path/to/init.pass --username admin

# Optional: manage household Users via CLI (also available in the web UI after signing in as admin)
BABYLOG_DATA_DIR=/var/lib/babylog ./babylog user create --username alice --password-file /path/to/alice.pass --force-change
BABYLOG_DATA_DIR=/var/lib/babylog ./babylog user list
BABYLOG_DATA_DIR=/var/lib/babylog ./babylog user reset-password --username alice --password-file /path/to/new.pass --force-change
BABYLOG_DATA_DIR=/var/lib/babylog ./babylog user disable --username alice
BABYLOG_DATA_DIR=/var/lib/babylog ./babylog user enable --username alice

# Start the server (listens on 127.0.0.1:21115 by default; set BABYLOG_COOKIE_SECURE=true behind HTTPS proxy)
BABYLOG_DATA_DIR=/var/lib/babylog GIN_MODE=release ./babylog serve
```

</details>

---

## Advanced Operations and Reverse Proxy

By default, BabyLog binds only to `127.0.0.1:21115`. For public internet access, place it behind a host HTTPS reverse proxy and back up your local SQLite database regularly.

<details>
<summary><strong>HTTPS Reverse Proxy Configuration (Caddy / Nginx)</strong></summary>

<br />

### Caddy Example

```caddyfile
baby.example.com {
	encode zstd gzip

	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
	}

	reverse_proxy 127.0.0.1:21115 {
		# Backend speaks HTTP on loopback; proxy appends the Secure attribute to the session cookie
		header_down Set-Cookie "(?i)(^babylog_session=.*)" "$1; Secure"
	}
}
```

### Reverse Proxy Notes

- **Enforce `Secure` cookies**: When running behind an HTTPS reverse proxy, set `BABYLOG_COOKIE_SECURE=true` on the backend so BabyLog emits `babylog_session` with the `Secure` attribute directly (no proxy header rewriting needed), or append `Secure` in Caddy/Nginx.
- **Preserve the original `Host` header**: All mutating endpoints enforce Same-Origin checks. Caddy forwards `Host` by default; on Nginx, explicitly set `proxy_set_header Host $http_host;`.
- **Pass through `Cache-Control` headers**: Do not override backend `Cache-Control` headers in your reverse proxy (`/api/*` is `no-store`, `index.html`/`sw.js`/`manifest.webmanifest` are `no-cache`, and `/assets/*` is `immutable`) so iOS and Android PWAs update reliably.

</details>

<details>
<summary><strong>One-Command Remote Database Backup (<code>scripts/backup.sh</code>)</strong></summary>

<br />

After cloning the repository locally, create a `.env.deploy` file at the repo root (ignored by `.gitignore`):

```sh
DEPLOY_HOST=user@your-server
```

Run [scripts/backup.sh](./scripts/backup.sh) to pull the live SQLite database (including WAL files) from the remote container, merge it locally into a single file, verify it with `PRAGMA integrity_check`, and save it under `~/Desktop/babylog-backups/`:

```sh
./scripts/backup.sh
./scripts/backup.sh -o /custom/backup/dir
```

</details>

---

## Local Development and Building from Source

<details>
<summary><strong>Tech stack, local dev commands, and building the Docker image from source</strong></summary>

<br />

### Tech Stack

- **Frontend**: React 19, Vite 8, TypeScript 7, shadcn (`base-nova`) + `@base-ui/react`, Tailwind CSS v4, TanStack Router / Query, Zustand, Recharts; Node 26.13.1 LTS (see [.node-version](./.node-version)) and pnpm 12.21.0. If NVS is installed, `nvs use` switches automatically using `.node-version`.
- **Backend**: Go (see [backend/go.mod](./backend/go.mod)), Gin, GORM + zero-CGO SQLite (`glebarez/sqlite` / `modernc.org/sqlite`), embedded `goose` migrations, `cobra` CLI, and `embed.FS` single-binary packaging.

### Development Commands

```bash
pnpm install
pnpm admin:init --password-file "$PASSWORD_FILE"
pnpm dev
```

Set `PASSWORD_FILE` to an existing private password file outside the repository. Passwords must be 12–1024 characters; only a single trailing LF or CRLF is stripped, and all other whitespace is preserved as-is. The default username is `admin` (override with `--username`); re-running initialization refuses to overwrite an existing Administrator.

Data is stored at `data/babylog.sqlite` (ignored by `.gitignore`). Set `BABYLOG_DATA_DIR` to use another directory (for example, sharing `~/.local/share/babylog-dev` across worktrees)—use the same value for both initialization and running. `pnpm dev` waits for the Go backend (hot-reloaded via `air`, default port `21115`) before launching the frontend (`http://127.0.0.1:11115`); override the port with `PORT` and the Vite proxy follows automatically.

- `pnpm dev:reset-db`: Reset the local dev database and re-initialize the Administrator (defaults to allowing only `./data`, `~/.local/share/*dev*`, and temp dirs; refuses to run in containers or production).
- `pnpm lint`: Run Biome checks, engineering guardrails, and `go vet`.
- `pnpm check`: Run TypeScript type checking.
- `pnpm test`: Run Go backend unit and integration tests (`CGO_ENABLED=0`).
- `pnpm build`: Build the frontend bundle and embed it into the single binary `bin/babylog`.
- `pnpm start`: Run `bin/babylog serve` to serve both UI and API (port `21115`).

### Building the Docker Image from Source

To build the container image directly from local source, layer [compose.build.yaml](./compose.build.yaml) on top of [compose.yaml](./compose.yaml):

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

</details>

---

## Roadmap

- [x] Multi-User isolation and multi-baby profiles (no open registration, isolated household data, up to 10 Baby Profiles per User)
- [x] Fast daily logging and Batch Backfill (Feeding / Sleep / Care / Health, Smart Defaults, continuous backfill)
- [x] Home Dashboard and multi-dimensional Insights (7 / 14 / 30 / 90-day trends, Care Rhythm, period summaries)
- [x] Growth tracking and teething milestones (weight / height / head circumference, interval gains, WHO percentile curves)
- [x] Vaccination Schedule and reminders (China NIP baseline, optional templates & custom doses, calendar/timeline views, 48-hour post-vaccine temperature alerts, `.ics` export)
- [x] HD PNG chart export and multi-sheet Excel (`.xlsx`) Daily Summary & detail export
- [x] Mobile home-screen PWA installation, light/dark eye-care themes, and one-handed mobile entry
- [x] One-line Docker deploy/upgrade script, single-binary releases, and local database backup script
- [ ] More reminders & to-dos (scheduled medicine reminders, well-baby checkups, and custom to-dos)

---

## Contributing and Security

- Contribution workflow, branching rules, and maintainer release guides: [CONTRIBUTING.md (Chinese)](./CONTRIBUTING.md) and [AGENTS.md (Chinese)](./AGENTS.md).
- Visual and component guidelines: [docs/design-system.md (Chinese)](./docs/design-system.md).
- Please do not report security vulnerabilities in public issues; disclose them privately via GitHub Security Advisories following [SECURITY.md (Chinese)](./SECURITY.md).
- Licensed under [Apache-2.0](./LICENSE).

---

## Acknowledgements

Special thanks to the [LINUX DO](https://linux.do) community for its warm, welcoming open-source spirit and generous technical sharing, as well as the open-source projects and design references that inspired BabyLog:

- **LINUX DO Community**: https://linux.do
- **Base UI**: https://base-ui.com/react/overview/quick-start
- **shadcn/ui**: https://ui.shadcn.com/docs
- **TanStack Router**: https://tanstack.com/router/latest
- **Design Reference**: https://github.com/ppxb/continew-ui-next
