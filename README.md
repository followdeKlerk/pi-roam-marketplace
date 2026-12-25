# Marketplace

**Browse, search, and one-click install community Pi Roam plugins — from inside Pi Roam.**

![Marketplace in Pi Roam](screenshot.png)

The catalog comes from [exomoon0/pi-roam-directory](https://github.com/exomoon0/pi-roam-directory), refreshed every 12 hours.

## Install

```sh
pi-roam plugin install git:github.com/followdeKlerk/pi-roam-marketplace
```

Then open **Marketplace** in Pi Roam. Requires Pi Roam 1.11.0+.

> Installing a plugin runs `pi-roam plugin install` on the Pi host. Review a plugin's code before installing it, as with any Pi Roam plugin.

## What you get

- **Preview cards** — screenshot from the plugin's README when it has one, generated tile when it doesn't. Version, category, author, and installed state on every card.
- **Author filter** — click an author to see all their plugins.
- **New & update badges** — "New" for plugins that recently joined the directory; a banner counts updates waiting for your installed plugins.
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
