// The Marketplace plugin's web facet: registers the Marketplace view and Settings UI.

import { Button, Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	AppsIcon,
	ErrorLine,
	RowNote,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { clampRefreshHours, MarketplaceKind, MarketplaceView } from "./contract.ts";
import { MarketplaceBrowseView, VIEW_READ } from "./marketplace-view.tsx";
import { messages } from "./messages.ts";
import { marketplaceRoute } from "./share.ts";

export default defineFacet((_host, self) => {
	thingPage(self, MarketplaceKind, {
		title: messages.message("kindTitle"),
		icon: AppsIcon,
		views: [
			{
				id: MarketplaceView,
				title: messages.message("viewTitle"),
				area: "main",
				component: MarketplaceBrowseView,
				route: marketplaceRoute,
				read: VIEW_READ,
			},
		],
		settings: { component: MarketplaceSettings, read: VIEW_READ },
	});
	self.contribute(Translations, messages.translations);
});

/** Settings UI for Marketplace configuration. */
export function MarketplaceSettings({ held, readOnly }: ThingSettingsProps<typeof MarketplaceKind, typeof VIEW_READ>) {
	const { t } = useMessages(messages);
	const data = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const saveAction = useAction(edit);

	const [urlDraft, setUrlDraft] = useState<string | undefined>(undefined);
	const [hoursDraft, setHoursDraft] = useState<string | undefined>(undefined);
	const [justSaved, setJustSaved] = useState(false);

	const catalogUrl = urlDraft ?? data.catalogUrl;
	const hoursText = hoursDraft ?? String(data.refreshHours);
	const parsedHours = clampRefreshHours(Number(hoursText), data.refreshHours);

	const dirty = catalogUrl !== data.catalogUrl || parsedHours !== data.refreshHours;

	const save = async () => {
		if (edit === undefined || !dirty) return;
		setJustSaved(false);
		const result = await saveAction.run((ctx) =>
			edit.configure(
				{
					catalogUrl,
					refreshHours: parsedHours,
				},
				ctx,
			),
		);
		if (result.kind === "done") {
			setUrlDraft(undefined);
			setHoursDraft(undefined);
			setJustSaved(true);
		}
	};

	return (
		<Stack align="stretch" gap="small" data-marketplace-settings="">
			<RowNote>{t("note")}</RowNote>
			<Field.Root>
				<Field.Label>{t("catalogUrlLabel")}</Field.Label>
				<Input
					data-marketplace-url-input=""
					disabled={edit === undefined || saveAction.pending}
					onValueChange={(value) => {
						setJustSaved(false);
						setUrlDraft(value === data.catalogUrl ? undefined : value);
					}}
					value={catalogUrl}
				/>
				<Field.Description>{t("catalogUrlHelp")}</Field.Description>
			</Field.Root>
			<Field.Root>
				<Field.Label>{t("refreshHoursLabel")}</Field.Label>
				<Input
					data-marketplace-hours-input=""
					disabled={edit === undefined || saveAction.pending}
					onValueChange={(value) => {
						setJustSaved(false);
						setHoursDraft(value === String(data.refreshHours) ? undefined : value);
					}}
					value={hoursText}
				/>
				<Field.Description>{t("refreshHoursHelp")}</Field.Description>
			</Field.Root>
			<ErrorLine text={saveAction.error} />
			{edit === undefined ? null : (
				<Stack align="center" direction="row" gap="xSmall">
					<Button
						data-marketplace-save=""
						disabled={!dirty || saveAction.pending}
						onClick={() => void save()}
						type="button"
					>
						{saveAction.pending ? t("saving") : t("save")}
					</Button>
					{justSaved && !dirty ? <Text role="status">{t("saved")}</Text> : null}
				</Stack>
			)}
		</Stack>
	);
}
