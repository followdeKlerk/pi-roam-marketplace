# Marketplace

**Browse, search, and one-click install community Pi Roam plugins — from inside Pi Roam.**

![Marketplace in Pi Roam](screenshot.png)

Marketplace caches [exomoon0/pi-roam-directory](https://github.com/exomoon0/pi-roam-directory) for 12 hours by default. Use Refresh to check sooner.

## Install

```sh
pi-roam plugin install git:github.com/followdeKlerk/pi-roam-marketplace
```

Then open **Marketplace** in Pi Roam. Requires Pi Roam 1.11.0+.

> Installing a plugin runs `pi-roam plugin install` on the Pi host. Review a plugin's code before installing it, as with any Pi Roam plugin.

## What you get

- **Preview cards** — each card shows category, author, installed state and the version when available. Previews load from eligible GitHub-hosted README images on a subsequent catalog load. Missing, unsupported or oversized images (over 4 MiB) get a generated tile.
- **Browse large directories** — search and filters cover the full catalog. The grid shows up to 120 matches at a time; use Show more to reveal the next group.
- **Author filter** — click an author to see all their plugins.
- **New & update badges** — “New” marks plugins first seen on this Pi in the last 14 days. The initial catalog and large imports (more than 50 additions and over 10% of the resulting catalog) are not badged. A banner counts available updates for installed plugins with known versions.
- **Collections** — Starter pack, Multi-agent toolkit, Look & feel. Install a whole bundle in one go.
- **Publish your plugin** — a form that validates your entry and generates the exact directory JSON + README row, with copy buttons and a pre-filled GitHub issue link. Nothing is submitted automatically; the maintainer verifies your manifest before listing.
- **Install profiles** — export your installed plugins as JSON, import on another Pi. You see the plan before anything installs, and only directory-known IDs ever install, using the directory's own commands.

## Configuration

The Marketplace thing's settings hold the catalog URL and refresh interval (1–168 hours), so you can point it at a fork of the directory.

## Develop

```sh
npm install --ignore-scripts
npm run check
npm test
npm run test:page
```

## License

MIT
