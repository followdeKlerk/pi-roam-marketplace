// Page test for MarketplaceBrowseView on page stand-ins.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { DEFAULT_MARKETPLACE_CONFIG, MarketplaceKind, MarketplaceView } from "../contract.ts";
import marketplaceWeb from "../web.tsx";

const pi = ids.workspace("pi");
const directory = ids.thing("mkt1", MarketplaceKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
let lastInstalledId: string | undefined;

beforeEach(async () => {
	lastInstalledId = undefined;
	const catalogUrl = standInValue<string>(DEFAULT_MARKETPLACE_CONFIG.catalogUrl);
	const refreshHours = standInValue<number>(DEFAULT_MARKETPLACE_CONFIG.refreshHours);

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: directory, kind: MarketplaceKind.name, name: "Marketplace", ticks: ["read", "edit"] }],
			},
			serve: [
				standIn(MarketplaceKind, ({ self }) => ({
					catalogUrl: () => catalogUrl.watch(self),
					refreshHours: () => refreshHours.watch(self),
					listCatalog: async () => ({
						fetchedAt: Date.now(),
						plugins: [
							{
								id: "badlogic.approvals",
								name: "Bash approvals",
								category: "Approvals, Secrets & Sign-in",
								description: "Asks before running bash commands.",
								repoUrl: "https://github.com/badlogic/pi-roam-approvals",
								installCmd: "pi-roam plugin install https://github.com/badlogic/pi-roam-approvals",
								authorName: "Mario Zechner",
								installed: false,
							},
							{
								id: "omaroam.themes",
								name: "OmaThemes",
								category: "UI, Themes & Accessibility",
								description: "Omarchy themes for Pi Roam.",
								repoUrl: "https://github.com/claudejaune/OmaRoam/tree/main/omaroam-themes",
								installCmd: "pi-roam plugin install git:github.com/claudejaune/OmaRoam",
								authorName: "claudejaune",
								installed: true,
								installedSource: "dir:/home/ndk/GitHub/OmaRoam/omaroam-themes",
							},
						],
					}),
					installPlugin: async ({ id }) => {
						lastInstalledId = id;
						return {
							ok: true,
							pluginId: id,
							source: "https://github.com/badlogic/pi-roam-approvals",
							output: "installed",
						};
					},
					removePlugin: async ({ source }) => ({ ok: true, source, output: "removed" }),
					updatePlugin: async ({ source }) => ({ ok: true, source, output: "updated" }),
					configure: async () => null,
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences", "coding"],
			facets: [{ name: "ndk.marketplace", facet: marketplaceWeb }],
			address: `/w/${pi}/t/${directory}?view=${MarketplaceView}`,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

it("lists plugins, filters by search, and installs a plugin", async () => {
	await page.screen.findByText("Bash approvals");
	await page.screen.findByText("OmaThemes");

	const search = document.querySelector<HTMLInputElement>("[data-marketplace-search]");
	assert.ok(search !== null, "search input");
	await page.user.type(search, "approvals");
	await waitFor(() => assert.equal(document.querySelector('[data-marketplace-plugin="omaroam.themes"]'), null));

	const installBtn = document.querySelector<HTMLButtonElement>('[data-marketplace-install="badlogic.approvals"]');
	assert.ok(installBtn !== null, "install button");
	await page.user.click(installBtn);

	await waitFor(() => assert.equal(lastInstalledId, "badlogic.approvals"));
	await waitFor(() => assert.ok(document.querySelector('[data-marketplace-remove="badlogic.approvals"]') !== null));
	assert.deepEqual(page.errors, []);
});
