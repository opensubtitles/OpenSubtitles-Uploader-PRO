# Web Deployment (uploader.opensubtitles.org)

The web build is served by `vite preview` on port 4173, run by systemd as the
`opensubtitles-uploader` service. `scripts/build/deploy.sh` builds and restarts
it; it never starts or kills the server process itself.

## One-time setup

The unit expects the checkout at `/home/opensubtitles-uploader-pro` and `npm`
on systemd's default `PATH`. Adjust `WorkingDirectory` / `ExecStart` in the
unit file if your server differs.

```bash
cp deploy/opensubtitles-uploader.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now opensubtitles-uploader
```

Stop any server started earlier by hand or by an old `deploy.sh`
(`nohup npm run preview ...`) before enabling the unit, or it will hold port
4173 and the unit fails with `--strictPort`.

The API key comes from `.env` in the checkout (`VITE_OPENSUBTITLES_API_KEY=...`).
It is embedded at build time; the service itself does not need it.

## Deploying

```bash
cd /home/opensubtitles-uploader-pro
./scripts/build/deploy.sh
```

When the unit is installed, the script:

1. Fetches and hard-resets the checkout to `origin/main`.
2. Runs `npm ci` if `package.json` / `package-lock.json` changed.
3. Builds into `dist.new/`. The live site keeps serving `dist/` meanwhile; a
   failed build never touches it.
4. Swaps it in: `dist` → `dist.old`, `dist.new` → `dist`.
5. Runs `systemctl restart opensubtitles-uploader` (through `sudo` when not root).
6. Health-checks `http://127.0.0.1:4173/` for up to 30 s. On failure it moves
   the new build to `dist.failed`, puts `dist.old` back, restarts, and exits 1.

The build regenerates `CHANGELOG.md` and `src/data/changelog.json` from GitHub
releases. The fresh data goes into the bundle; the script then restores both
files so `git status` stays clean.

Options: `--skip-build` (restart + health check only), `--force-install`,
`--clean` (drop the Vite cache), `--api-key KEY`. `--dev` runs the Vite dev
server on port 5173 instead and is not managed by systemd.

Without the unit installed (e.g. on a laptop) the script only pulls, installs
and builds.

## Operating the service

```bash
systemctl status opensubtitles-uploader
journalctl -u opensubtitles-uploader -f       # follow logs
systemctl restart opensubtitles-uploader
```

The unit restarts the server 3 s after any crash (`Restart=always`).

### Manual rollback

The previous build stays in `dist.old/` until the next deploy:

```bash
cd /home/opensubtitles-uploader-pro
mv dist dist.bad && mv dist.old dist && systemctl restart opensubtitles-uploader
```

## Known gaps

- Vite documents `vite preview` as not meant for production. `dist/` is
  static, so a small static server would be sturdier.
- The `Cross-Origin-Embedder-Policy` / `Cross-Origin-Opener-Policy` headers
  in `vite.config.js` are set only under `server` (dev), not `preview`, so
  production serves without them. Check the FFmpeg WASM path before adding
  them: `require-corp` also blocks cross-origin resources that lack CORP/CORS
  headers.
