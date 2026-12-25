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
