# my.cdn

A tiny personal image CDN on Cloudflare Workers. Clone it, run one command, and you have your own.

![preview](https://cdn.infopanel.org/i/my-cdn-preview.png)

Works best with a domain so you can get email login and sweet links, but you can also run it from workers.dev if you want.

## Setup

You need [Bun](https://bun.sh) and a Cloudflare account. A domain on Cloudflare is optional.

```bash
bun install
bun run setup
```

Setup logs you in to Cloudflare if needed (and asks which account, if you have several), asks for an app name, a primary color, the domain to serve from, and your email, then shows you exactly what it's about to create before it touches anything:

- a Worker on your custom domain (Cloudflare handles DNS and TLS) or a `*.workers.dev` address
- a D1 database with the schema from `migrations/`
- an R2 bucket for the files
- on Paid, Email Sending on the domain for the magic-link emails
- a locally generated `BETTER_AUTH_SECRET`, stored as a worker secret
- your email as the first user

Setup detects whether the account is on Workers Free or Paid and adapts:

- **Paid**: sign-in is by emailed magic link. Setup enables Email Sending on your domain, and anyone you add at `/u` gets sign-in emails.
- **Free**: Cloudflare doesn't offer outbound email on Free, so sign-in is email + password. Setup asks for your password, stores it hashed (PBKDF2-SHA256, 100k iterations), and `/u` lets you add users with a password you hand them. Everyone can change their own password from the header. Everything else (uploads, galleries, D1, R2, image resizing) fits in the free tier for personal use.

You can serve from a custom domain on your account or from a free `*.workers.dev` address, on either plan.

It writes `wrangler.jsonc` and `.dev.vars` for you. Both are gitignored, so your ids and secrets never end up in a fork. The committed [wrangler.template.jsonc](wrangler.template.jsonc) is the source of truth for bindings.

Change the name or color later by editing `APP_NAME` and `APP_COLOR` (any hex) under `vars` in `wrangler.jsonc` and redeploying.

## Settings page

`/settings` shows how much data is stored, against the 10 GB that R2 includes free.

## Day to day

```bash
bun run dev                        # http://localhost:8787, sign-in links print to the console
bun run deploy                     # build, apply pending migrations, wrangler deploy
bun run user:add someone@x.com --remote   # add a user from the CLI (or use /u in the app); add --password '…' on Free
bun run db:migrate                 # apply new migrations to production
bun run seed:images --count 1000   # fill the local dev database with synthetic images
```

## Doc shares

Signed-in users can publish static artifacts, mostly HTML pages and Markdown, at `/d/<name>-<random>/`. Anyone with a link can view the share, but only its owner can list, replace or delete it. There is no public listing.

- `/docs` lists your shares and publishes files or a folder from the browser.
- `.md` renders as a styled page (`?raw` for the source). Everything else is served as is, and relative links between files in a share work. A folder's `index.html` or `index.md` is what the share URL shows.
- Shared pages are served with a CSP `sandbox` (no `allow-same-origin`), so their scripts can't use your session. The catch: `localStorage` and cookies don't work inside shares.
- Limits: 25 MB per file, 50 MB and 200 files per share. Files live in R2 under `d/`, metadata in D1.

### `cdn-share` CLI

Create a token under **Settings → API tokens** and copy the install line shown there. It downloads the script from `/cli/cdn-share` and writes `~/.config/cdn-share/env`. The script needs only `sh` and `curl`.

```bash
cdn-share report.html              # publish one file, prints the URL
cdn-share ./site launch-notes      # publish a folder, with a name for the URL
pbpaste | cdn-share -f page.html   # publish stdin
cdn-share -e <url> ./site          # replace a share's files, same URL
cdn-share ls                       # your shares
cdn-share cat <url>                # print a share's source
cdn-share rm <url>
```

API tokens only work on `/api/docs` and can be revoked one at a time. `/cli/SKILL.md` is a short Claude Code skill for the CLI; Settings shows the install line.


[raycast/](raycast) is a Raycast 2.4+ extension that searches your images and copies or pastes their URLs. Run `cd raycast && npm install && npm run dev`, then enter your base URL when Raycast asks.

## Stack

Workers + static assets · D1 · R2 · Images binding · Email Service · React + Mantine, bundled by Bun.

## Notes

- `sharp` can't run on Workers (native libvips), so resizing and recompression use the Cloudflare Images binding. Output keeps the input format (JPEG/PNG/GIF/WebP/AVIF) at quality 85.
- Images are keyed in R2 by a random id, so renames and aliases never move files.
- Delivery responses are cached for a day. Renames and deletes purge the edge cache in the colo that handled the request; other colos expire naturally.
- SVG image uploads are rejected on purpose (they can carry scripts). Doc shares can contain SVG because they're sandboxed.
- If your domain already had a DNS record, the first deploy fails with a conflict. `bunx wrangler deploy --force` replaces the record with the worker.
