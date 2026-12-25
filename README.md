# Marketplace

Browse, search, and one-click install community Pi Roam plugins from inside Pi Roam.

The catalog comes from [exomoon0/pi-roam-directory](https://github.com/exomoon0/pi-roam-directory) (`data/plugins.json`), refreshed every 12 hours by default. Each card shows a preview image taken from the plugin repo's README when it has a suitable screenshot (resolved in the background and cached, so previews appear from the next load, and served through Marketplace's own preview route since Pi Roam blocks external images; otherwise a generated initials tile), the plugin's version when the directory entry carries one, its category and author (click an author to see all their plugins), whether it is already installed on this Pi, a "New" badge for plugins that recently appeared in the directory, and a link to its repository. Curated collections (Starter pack, Multi-agent toolkit, Look & feel) filter the list to a bundle you can install in one go with "Install all". When updates are available for installed plugins, a banner at the top of the page shows the count.

## Install

```sh
pi-roam plugin install git:github.com/followdeKlerk/pi-roam-marketplace
```

Then open **Marketplace** in Pi Roam. Installing a plugin from the list runs `pi-roam plugin install` on the Pi host — review a plugin's code before installing it, as with any Pi Roam plugin. Monorepo plugins are cloned under `~/.local/share/pi/marketplace-clones/` and installed from their subfolder.

## Configuration

The Marketplace thing's settings hold the catalog URL and refresh interval (hours, clamped 1–168), so you can point it at a fork of the directory.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

Requires Pi Roam 1.11.0 or newer (`@earendil-works/pi-roam` peer `^1.11.0`).

## License

MIT
