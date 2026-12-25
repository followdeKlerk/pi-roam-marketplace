// The maker of the plugin's names: each is `<name>.<short>` (writing-plugins.md, step 1). A module of its own that
// imports nothing of the plugin's, so every file declaring a name imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

// The maker of the plugin's names.
export const marketplacePlugin = plugin("ndk.marketplace");

/** Same-origin route serving card preview images (`GET <route>/<plugin-id>`); Pi Roam's CSP blocks external images. */
export const PREVIEW_ROUTE = marketplacePlugin.route("preview");
