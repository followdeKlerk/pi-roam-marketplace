# Marketplace

![Marketplace in Pi Roam](screenshot.png)

Browse, search, and one-click install community Pi Roam plugins from inside Pi Roam.

The catalog comes from [exomoon0/pi-roam-directory](https://github.com/exomoon0/pi-roam-directory) (`data/plugins.json`), refreshed every 12 hours by default. Each card shows a preview image taken from the plugin repo's README when it has a suitable screenshot (resolved in the background and cached, so previews appear from the next load, and served through Marketplace's own preview route since Pi Roam blocks external images; otherwise a generated initials tile), the plugin's version when the directory entry carries one, its category and author (click an author to see all their plugins), whether it is already installed on this Pi, a "New" badge for plugins that recently appeared in the directory, and a link to its repository. Curated collections (Starter pack, Multi-agent toolkit, Look & feel) filter the list to a bundle you can install in one go with "Install all". When updates are available for installed plugins, a banner at the top of the page shows the count.

**Publish your plugin** opens a form (name, ID, category from the directory's list, description, repository, install command, author) that validates the entry and generates the exact `data/plugins.json` object and README table row for [exomoon0/pi-roam-directory](https://github.com/exomoon0/pi-roam-directory), with copy buttons, a pre-filled GitHub issue link, and links to edit both files in your fork for a pull request. GitHub cannot pre-fill a PR that edits existing files, and nothing is submitted automatically — the directory maintainer verifies your `plugin.json` manifest before listing.

**Install profiles** exports the directory plugins installed on this Pi (IDs, sources, and known versions) as JSON you can copy or download, and imports a profile pasted or loaded from a file on another Pi. Importing shows a plan first — to install, already installed, and IDs the directory doesn't know — and only installs after you confirm, one by one with progress and a failure summary. Only directory-known IDs are ever installed, using the directory's own install commands; install commands or sources inside an imported file are ignored.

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
