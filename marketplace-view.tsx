// Full Marketplace browser view rendered in Pi Roam's main pane.

import { Button, IconButton, Input } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	ErrorLine,
	OpenInNewIcon,
	RefreshIcon,
	type ThingViewProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { CatalogPlugin, MarketplaceKind } from "./contract.ts";
import styles from "./marketplace.module.css";
import { messages } from "./messages.ts";

export const VIEW_READ = ["catalogUrl", "refreshHours"] as const;

const ALL_CATEGORY = "__all__";
const INSTALLED_CATEGORY = "__installed__";

function formatRelativeAge(fetchedAt: number | undefined, justNow: string, never: string): string {
	if (!fetchedAt) return never;
	const diffMs = Math.max(0, Date.now() - fetchedAt);
	const mins = Math.floor(diffMs / 60_000);
	if (mins < 1) return justNow;
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	return `${days}d ago`;
}

export function MarketplaceBrowseView({ held }: ThingViewProps<typeof MarketplaceKind, typeof VIEW_READ>) {
	const { t } = useMessages(messages);
	const read = held.can.read;
	const edit = held.can.edit;
	const catalogAction = useAction(read);
	const mutateAction = useAction(edit);

	const [plugins, setPlugins] = useState<readonly CatalogPlugin[]>([]);
	const [fetchedAt, setFetchedAt] = useState<number | undefined>(undefined);
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState(ALL_CATEGORY);
	const [busyId, setBusyId] = useState<string | undefined>(undefined);
	const [statusNote, setStatusNote] = useState<string | undefined>(undefined);

	const loadCatalog = useEffectEvent(async (refresh: boolean) => {
		if (read === undefined) return;
		const res = await catalogAction.overlap((ctx) => read.listCatalog({ refresh }, ctx));
		if (res.kind === "done") {
			setPlugins(res.value.plugins);
			setFetchedAt(res.value.fetchedAt);
		}
	});

	useEffect(() => {
		void held.data.catalogUrl;
		void held.data.refreshHours;
		void read;
		void loadCatalog(false);
	}, [held.data.catalogUrl, held.data.refreshHours, read]);

	const categories = useMemo(() => {
		const counts = new Map<string, number>();
		for (const p of plugins) {
			counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
		}
		return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
	}, [plugins]);

	const installedCount = useMemo(() => plugins.filter((p) => p.installed).length, [plugins]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return plugins.filter((p) => {
			if (category === INSTALLED_CATEGORY && !p.installed) return false;
			if (category !== ALL_CATEGORY && category !== INSTALLED_CATEGORY && p.category !== category) return false;
			if (q.length === 0) return true;
			return (
				p.name.toLowerCase().includes(q) ||
				p.id.toLowerCase().includes(q) ||
				p.description.toLowerCase().includes(q) ||
				p.authorName.toLowerCase().includes(q) ||
				p.category.toLowerCase().includes(q)
			);
		});
	}, [plugins, query, category]);

	if (read === undefined) return null;

	const handleInstall = async (plugin: CatalogPlugin) => {
		if (edit === undefined || busyId !== undefined) return;
		setBusyId(plugin.id);
		setStatusNote(undefined);
		const res = await mutateAction.run((ctx) =>
			edit.installPlugin({ id: plugin.id, repoUrl: plugin.repoUrl, installCmd: plugin.installCmd }, ctx),
		);
		setBusyId(undefined);
		if (res.kind === "done") {
			setPlugins((prev) =>
				prev.map((p) => (p.id === plugin.id ? { ...p, installed: true, installedSource: res.value.source } : p)),
			);
			setStatusNote(`${plugin.name}: ${t("installSuccess")}`);
		}
	};

	const handleRemove = async (plugin: CatalogPlugin) => {
		if (edit === undefined || busyId !== undefined || !plugin.installedSource) return;
		const source = plugin.installedSource;
		setBusyId(plugin.id);
		setStatusNote(undefined);
		const res = await mutateAction.run((ctx) => edit.removePlugin({ source }, ctx));
		setBusyId(undefined);
		if (res.kind === "done") {
			setPlugins((prev) =>
				prev.map((p) =>
					p.installedSource === source ? { ...p, installed: false, installedSource: undefined } : p,
				),
			);
			setStatusNote(`${plugin.name}: ${t("removeSuccess")}`);
		}
	};

	return (
		<div className={styles.root} data-marketplace-root="">
			<div className={styles.header}>
				<div className={styles.controlsRow}>
					<Input
						className={styles.searchInput}
						data-marketplace-search=""
						onValueChange={setQuery}
						placeholder={t("searchPlaceholder")}
						value={query}
					/>
					<select
						aria-label={t("allCategories")}
						className={styles.categorySelect}
						data-marketplace-category=""
						onChange={(e) => setCategory(e.target.value)}
						value={category}
					>
						<option value={ALL_CATEGORY}>
							{t("allCategories")} ({plugins.length})
						</option>
						<option value={INSTALLED_CATEGORY}>
							{t("installedOnly")} ({installedCount})
						</option>
						{categories.map(([cat, count]) => (
							<option key={cat} value={cat}>
								{cat} ({count})
							</option>
						))}
					</select>
					<IconButton
						aria-label={t("refresh")}
						className={styles.refreshBtn}
						data-marketplace-refresh=""
						density="default"
						disabled={catalogAction.pending}
						hierarchy="secondary"
						onClick={() => void loadCatalog(true)}
						title={t("refresh")}
						type="button"
					>
						<RefreshIcon size={18} />
					</IconButton>
				</div>

				<div className={styles.metaRow}>
					<span>
						{filtered.length} / {plugins.length} {t("pluginsCount")} · {installedCount} {t("installedCount")}
					</span>
					<span>
						{t("updatedLabel")} {formatRelativeAge(fetchedAt, t("justNow"), t("never"))} (auto every{" "}
						{held.data.refreshHours}h)
					</span>
				</div>

				{statusNote ? (
					<div className={styles.statusBanner} data-marketplace-status="">
						{statusNote}
					</div>
				) : null}
				<ErrorLine text={catalogAction.error ?? mutateAction.error} />
			</div>

			<div className={styles.scrollArea} data-marketplace-list="">
				{catalogAction.pending && plugins.length === 0 ? (
					<div className={styles.placeholder}>{t("loading")}</div>
				) : filtered.length === 0 ? (
					<div className={styles.placeholder}>{t("noMatches")}</div>
				) : (
					<div className={styles.grid}>
						{filtered.map((plugin) => {
							const isBusy = busyId === plugin.id;
							return (
								<article
									className={`${styles.card} ${plugin.installed ? styles.cardInstalled : ""}`}
									data-marketplace-plugin={plugin.id}
									key={plugin.id}
								>
									<div className={styles.cardTop}>
										<div className={styles.cardTitleGroup}>
											<h3 className={styles.cardTitle}>{plugin.name}</h3>
											<code className={styles.cardId}>{plugin.id}</code>
										</div>
										{plugin.installed ? (
											<span className={styles.installedBadge} data-marketplace-installed-badge="">
												<CheckIcon size={14} />
												<span>{t("installed")}</span>
											</span>
										) : null}
									</div>

									<div className={styles.cardMeta}>
										{plugin.version !== undefined ? (
											<span className={styles.versionBadge} data-marketplace-version={plugin.version}>
												v{plugin.version}
											</span>
										) : null}
										<span className={styles.categoryTag}>{plugin.category}</span>
										<span className={styles.authorText}>by {plugin.authorName}</span>
									</div>

									<p className={styles.cardDesc}>{plugin.description}</p>

									<div className={styles.cardFooter}>
										{plugin.repoUrl ? (
											<a
												className={styles.repoLink}
												href={plugin.repoUrl}
												rel="noopener noreferrer"
												target="_blank"
											>
												<span>{t("github")}</span>
												<OpenInNewIcon size={14} />
											</a>
										) : (
											<span />
										)}

										{edit !== undefined ? (
											plugin.installed ? (
												<Button
													data-marketplace-remove={plugin.id}
													density="compact"
													disabled={busyId !== undefined || !plugin.installedSource}
													hierarchy="tertiary"
													onClick={() => void handleRemove(plugin)}
													type="button"
												>
													{isBusy ? t("removing") : t("remove")}
												</Button>
											) : (
												<Button
													data-marketplace-install={plugin.id}
													density="compact"
													disabled={busyId !== undefined}
													hierarchy="secondary"
													onClick={() => void handleInstall(plugin)}
													type="button"
												>
													{isBusy ? t("installing") : t("install")}
												</Button>
											)
										) : null}
									</div>
								</article>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}
