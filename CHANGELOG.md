## [0.8.0]

### Added

- Saved plugins: save up to 200 plugin IDs per person on this Pi and find them again with the Saved filter. Saved IDs stay private and are not included in install profiles.
- Copy link: share a link that opens an exact plugin in this Marketplace for someone who already has access. A link never changes the catalog or starts an install.
- Installation review: before confirming an install, collection or profile import, inspect the resolved npm package, Git source or repository subfolder and declared requirements. The server checks the source against its current catalog snapshot.
- Update review: installed plugins grouped by source with version comparison and GitHub Releases links where the repository is recognized. Updating or removing a source lists the known directory entries it affects; updates stay manual.

### Changed

- Narrow Marketplace panes now prioritize search and results, with larger touch controls.
- Catalog loading is hardened (a broken or empty fetch no longer blanks a working cache), New badges survive refreshes without re-flooding, preview-image requests back off when GitHub pushes back, and browse state/focus are preserved across reloads.

## [0.7.0]

### Fixed

- "New" badge flood: when the directory adds a large batch at once (417 plugins in one commit on 2026-12-26), the batch now baselines silently instead of badging nearly half the store for 14 days. A flood already stamped by an older version clears on the next catalog load; ordinary arrivals still badge.
- Rendering at 900+ plugins: the grid now renders the first 120 cards with a "Show more" button for the rest (resetting whenever search or filters change) and off-screen cards skip layout/paint. Counts stay honest ("Showing 120 / 949 plugins").

## [0.6.0]

### Added

- Publish your plugin: a form that validates a submission (dot-separated lowercase ID, reserved `pi.`/`earendil.` prefixes refused, https GitHub repository, single install command, existing directory category) and generates the exact `data/plugins.json` entry and README table row for exomoon0/pi-roam-directory, with copy buttons, a pre-filled GitHub issue link, and edit links for both files. Nothing is submitted automatically; the generated entry honestly says the maintainer still has to verify the manifest.
- Install profiles: export the installed directory plugins (IDs, sources, known versions) as copyable/downloadable JSON, and import a profile by paste or file. Import is size- and count-capped, shows a plan (to install / already installed / unknown IDs) before anything installs, then installs the missing plugins one by one with progress and a failure summary. Only directory-known IDs install, always with the directory's own install command — commands and sources inside an imported file are ignored.

## [0.5.0]

### Added

- Card preview images: the first suitable screenshot from each plugin repo's README (badges, shields, logos, and tiny images skipped), resolved in the background and cached on disk — images appear from the next catalog load, with a generated initials tile until then and whenever a repo has no suitable image. Images are served through Marketplace's own same-origin preview route (Pi Roam's CSP blocks external images), which only fetches GitHub-hosted images for catalog plugins; README fetches go only to raw.githubusercontent.com URLs derived from the directory's github.com repo links.
- Collections: curated bundles (Starter pack, Multi-agent toolkit, Look & feel) as filter chips with a banner showing how many are installed, plus "Install all" that installs the missing members one by one and reports any failures by name without stopping the rest.

## [0.4.0]

### Added

- Author filter: click an author on any card to list all their plugins, with a banner to clear back to the full list.
- "New" badges for plugins that appeared in the directory since the previous catalog snapshot, kept for 14 days. Existing caches migrate without badging the whole catalog.
- Updates banner at the top of the Marketplace page with the count of available updates, plus "Updates available" and "New arrivals" filters.

## [0.3.0]

### Added

- Update detection: installed version vs catalog version, with an Update button.
- Directory checked-date freshness on each card.
- Requirements warnings pulled from directory notes/descriptions.
- Sort by directory order, name, version, or installed first.
- Search also covers notes, requirements, and version.

## [0.2.0]

### Added

- Version badge on each Marketplace card, taken from the directory entry's notes when it carries one; no badge when it doesn't.

## [0.1.0]

### Added

- First version.
