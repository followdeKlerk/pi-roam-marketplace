// Full Marketplace browser view rendered in Pi Roam's main pane.

import { Button, IconButton, Input } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	ErrorLine,
	OpenInNewIcon,
	RefreshIcon,
	type ThingViewProps,
	useAction,
	useLinks,
	useMessages,
	usePublicHref,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { COLLECTIONS, collectionById } from "./collections.ts";
import {
	authorKey,
	type CatalogPlugin,
	compareVersions,
	countUpdates,
	hasUpdate,
	type MarketplaceKind,
	MarketplaceView,
} from "./contract.ts";
import styles from "./marketplace.module.css";
import { messages } from "./messages.ts";
import { PREVIEW_ROUTE } from "./plugin.ts";
import {
	buildProfile,
	buildSubmission,
	MAX_PROFILE_CHARS,
	parseProfile,
	planImport,
	profileToText,
	type Submission,
} from "./publish-profile.ts";
import { ActionReview } from "./review.tsx";
import { isValidPluginId, marketplaceRoute } from "./share.ts";
import { UpdateReview } from "./update-review.tsx";

export const VIEW_READ = ["catalogUrl", "refreshHours"] as const;

const ALL_CATEGORY = "__all__";
const INSTALLED_CATEGORY = "__installed__";
const UPDATES_CATEGORY = "__updates__";
const SAVED_CATEGORY = "__saved__";
const NEW_CATEGORY = "__new__";
/** Cards rendered at once; "Show more" reveals the next chunk. The catalog
 * passed 900 plugins, and rendering every card made first open and typing jank. */
export const RENDER_PAGE_SIZE = 120;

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

/** Initials for the generated preview fallback: first letters of the first two name words. */
function initialsOf(name: string): string {
	const words = name.split(/[^A-Za-z0-9]+/).filter((w) => w.length > 0);
	const letters = words.slice(0, 2).map((w) => (w[0] ?? "").toUpperCase());
	return letters.join("") || "?";
}

/** Deterministic dark-friendly gradient for the preview fallback, seeded by plugin ID + category. */
function fallbackGradient(plugin: CatalogPlugin): string {
	let hash = 0;
	for (const ch of `${plugin.id}|${plugin.category}`) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
	const hue = hash % 360;
	return `linear-gradient(135deg, hsl(${hue} 42% 34%), hsl(${(hue + 48) % 360} 48% 20%))`;
}

/** Copy text, falling back to a temporary textarea when the clipboard API is unavailable. */
async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText !== undefined) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Fall through to the textarea route.
	}
	try {
		const area = document.createElement("textarea");
		area.value = text;
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		try {
			area.select();
			return document.execCommand("copy");
		} finally {
			area.remove();
		}
	} catch {
		return false;
	}
}

/** Download text as a file via a blob URL that is revoked right after the click. */
function downloadText(filename: string, text: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function checkedAge(checkedAt: string | undefined, label: string): string | undefined {
	if (checkedAt === undefined) return undefined;
	const then = Date.parse(checkedAt);
	if (Number.isNaN(then)) return undefined;
	const days = Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
	return `${label} ${days === 0 ? "today" : days === 1 ? "1d ago" : `${days}d ago`}`;
}

type BrowseProps = ThingViewProps<typeof MarketplaceKind, typeof VIEW_READ, string | undefined>;
export function MarketplaceBrowseView(props: BrowseProps) {
	return <Browser key={JSON.stringify([props.thing, props.held.data.catalogUrl, props.route.value])} {...props} />;
}
function Browser({ held, thing, workspace, route }: BrowseProps) {
	const links = useLinks();
	const publicHref = usePublicHref();
	const sharedId = route.value;
	const [copiedId, setCopiedId] = useState<string>();
	const [review, setReview] = useState<{
		kind: "install" | "update" | "remove";
		targets: readonly CatalogPlugin[];
		run: () => Promise<void>;
	}>();
	const [saved, setSaved] = useState<ReadonlySet<string>>();

	const { t } = useMessages(messages);
	const read = held.can.read;
	const edit = held.can.edit;
	const catalogAction = useAction(read);
	const mutateAction = useAction(edit);
	const saveAction = useAction(read);
	const loadSaved = useEffectEvent(async () => {
		if (!read) return;
		if (saveAction.pending) return;
		const res = await saveAction.overlap((ctx) => read.listSaved({}, ctx));
		if (res.kind === "done") setSaved(new Set(res.value.ids));
	});
	useEffect(() => {
		if (!read) return;
		void loadSaved();
		const onFocus = () => {
			if (!document.hidden) void loadSaved();
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [read]);
	const toggleSave = async (id: string) => {
		if (!read || !saved || saveAction.pending) return;
		const res = await saveAction.run((ctx) =>
			read.setSaved({ id, saved: !saved.has(id), catalogUrl: held.data.catalogUrl }, ctx),
		);
		if (res.kind === "done") setSaved(new Set(res.value.ids));
	};
	useEffect(() => {
		if (!copiedId) return;
		const timeout = setTimeout(() => setCopiedId(undefined), 2500);
		return () => clearTimeout(timeout);
	}, [copiedId]);
	const share = async (id: string) => {
		if (!publicHref || !isValidPluginId(id)) return;
		const href = links.href(
			{ kind: "thing", workspace, thing },
			{ kind: "view", view: MarketplaceView, piece: marketplaceRoute.format(id) },
		);
		const copied = await copyText(publicHref(href));
		setCopiedId(copied ? id : undefined);
		setStatusNote(copied ? t("linkCopied") : t("copyFailed"));
	};

	const [plugins, setPlugins] = useState<readonly CatalogPlugin[]>([]);
	const [fetchedAt, setFetchedAt] = useState<number | undefined>(undefined);
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState(ALL_CATEGORY);
	const [sort, setSort] = useState("catalog");
	const [busyId, setBusyId] = useState<string | undefined>(undefined);
	const [statusNote, setStatusNote] = useState<string | undefined>(undefined);
	const [author, setAuthor] = useState<
		{ readonly key: string; readonly name: string; readonly github?: string } | undefined
	>(undefined);
	const [collectionId, setCollectionId] = useState<string | undefined>(undefined);
	const [installAll, setInstallAll] = useState<
		{ readonly currentName: string; readonly done: number; readonly total: number } | undefined
	>(undefined);
	const [failedPreviews, setFailedPreviews] = useState<ReadonlySet<string>>(new Set());
	const [visibleState, setVisibleState] = useState<{ readonly key: string; readonly count: number }>({
		key: "",
		count: RENDER_PAGE_SIZE,
	});
	const [panel, setPanel] = useState<"publish" | "profiles" | undefined>(undefined);
	const [publishFields, setPublishFields] = useState({
		name: "",
		id: "",
		category: "",
		description: "",
		repoUrl: "",
		installCmd: "",
		authorName: "",
		authorGithub: "",
		version: "",
	});
	const [submission, setSubmission] = useState<Submission | undefined>(undefined);
	const [publishErrors, setPublishErrors] = useState<readonly string[]>([]);
	const [importText, setImportText] = useState("");
	const [importError, setImportError] = useState<string | undefined>(undefined);
	const [importPlanIds, setImportPlanIds] = useState<
		| {
				readonly toInstall: readonly string[];
				readonly alreadyInstalled: readonly string[];
				readonly unknownIds: readonly string[];
		  }
		| undefined
	>(undefined);
	const [profileProgress, setProfileProgress] = useState<
		{ readonly currentName: string; readonly done: number; readonly total: number } | undefined
	>(undefined);
	const [filtersOpen, setFiltersOpen] = useState(false);
	const filtersPanelId = useId();
	const listRef = useRef<HTMLDivElement>(null);
	const pendingFocusIdRef = useRef<string | undefined>(undefined);
	const [liveAnnouncement, setLiveAnnouncement] = useState("");

	const loadCatalog = async (refresh: boolean) => {
		if (read === undefined) return;
		const res = await catalogAction.overlap((ctx) => read.listCatalog({ refresh }, ctx));
		if (res.kind === "done") {
			setReview(undefined);
			setPlugins(res.value.plugins);
			setFetchedAt(res.value.fetchedAt);
			setCategory((prev) => {
				if (
					prev === ALL_CATEGORY ||
					prev === SAVED_CATEGORY ||
					prev === INSTALLED_CATEGORY ||
					prev === UPDATES_CATEGORY ||
					prev === NEW_CATEGORY
				)
					return prev;
				return res.value.plugins.some((p) => p.category === prev) ? prev : ALL_CATEGORY;
			});
		}
	};
	const loadCurrentCatalog = useEffectEvent(() => loadCatalog(false));

	useEffect(() => {
		void held.data.catalogUrl;
		setFailedPreviews((prev) => (prev.size === 0 ? prev : new Set()));
	}, [held.data.catalogUrl]);

	useEffect(() => {
		void held.data.catalogUrl;
		void held.data.refreshHours;
		void read;
		void loadCurrentCatalog();
	}, [held.data.catalogUrl, held.data.refreshHours, read]);

	const categories = useMemo(() => {
		const counts = new Map<string, number>();
		for (const p of plugins) {
			counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
		}
		return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
	}, [plugins]);

	const installedCount = useMemo(() => plugins.filter((p) => p.installed).length, [plugins]);
	const updateCount = useMemo(() => countUpdates(plugins), [plugins]);
	const newCount = useMemo(() => plugins.filter((p) => p.isNew).length, [plugins]);
	const authorCount = useMemo(
		() => (author === undefined ? 0 : plugins.filter((p) => authorKey(p) === author.key).length),
		[plugins, author],
	);
	const collection = collectionById(collectionId);
	const collectionMembers = useMemo(() => {
		if (collection === undefined) return [];
		const byId = new Map(plugins.map((p) => [p.id, p]));
		return collection.pluginIds.flatMap((id) => {
			const plugin = byId.get(id);
			return plugin === undefined ? [] : [plugin];
		});
	}, [plugins, collection]);
	const profileExportText = useMemo(() => profileToText(buildProfile(plugins)), [plugins]);
	// The reviewed plan is stored as IDs and re-resolved against the current
	// catalog at render and at confirm time, so installs always use the
	// catalog's own repoUrl/installCmd, never anything from the import file.
	const importPlan = useMemo(() => {
		if (importPlanIds === undefined) return undefined;
		const byId = new Map(plugins.map((p) => [p.id, p]));
		const resolve = (ids: readonly string[]) =>
			ids.flatMap((id) => {
				const plugin = byId.get(id);
				return plugin === undefined ? [] : [plugin];
			});
		return {
			toInstall: resolve(importPlanIds.toInstall).filter((p) => !p.installed),
			alreadyInstalled: resolve(importPlanIds.alreadyInstalled),
			unknownIds: importPlanIds.unknownIds,
		};
	}, [plugins, importPlanIds]);
	const collectionInstalled = collectionMembers.filter((p) => p.installed).length;
	const collectionMissing = collection === undefined ? 0 : collection.pluginIds.length - collectionMembers.length;

	const unavailable = useMemo(() => {
		const known = new Set(plugins.map((p) => p.id));
		return [...(saved ?? [])].filter((id) => !known.has(id));
	}, [plugins, saved]);
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		const memberIds = collection === undefined ? undefined : new Set(collection.pluginIds);
		const matches = plugins.filter((p) => {
			if (sharedId !== undefined) return p.id === sharedId;
			if (category === SAVED_CATEGORY && !saved?.has(p.id)) return false;
			if (memberIds !== undefined && !memberIds.has(p.id)) return false;
			if (author !== undefined && authorKey(p) !== author.key) return false;
			if (category === INSTALLED_CATEGORY && !p.installed) return false;
			if (category === UPDATES_CATEGORY && !hasUpdate(p)) return false;
			if (category === NEW_CATEGORY && !p.isNew) return false;
			if (
				category !== SAVED_CATEGORY &&
				category !== ALL_CATEGORY &&
				category !== INSTALLED_CATEGORY &&
				category !== UPDATES_CATEGORY &&
				category !== NEW_CATEGORY &&
				p.category !== category
			)
				return false;
			if (q.length === 0) return true;
			return (
				p.name.toLowerCase().includes(q) ||
				p.id.toLowerCase().includes(q) ||
				p.description.toLowerCase().includes(q) ||
				p.authorName.toLowerCase().includes(q) ||
				p.category.toLowerCase().includes(q) ||
				(p.notes?.toLowerCase().includes(q) ?? false) ||
				(p.requirements?.toLowerCase().includes(q) ?? false) ||
				(p.version?.includes(q) ?? false)
			);
		});
		const sorted = [...matches];
		if (sort === "catalog" && collection !== undefined) {
			const order = new Map(collection.pluginIds.map((id, index) => [id, index]));
			sorted.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
		} else if (sort === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));
		else if (sort === "version")
			sorted.sort(
				(a, b) => compareVersions(b.version ?? "0.0.0", a.version ?? "0.0.0") || a.name.localeCompare(b.name),
			);
		else if (sort === "installed")
			sorted.sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name));
		return sorted;
	}, [plugins, query, category, sort, author, collection, saved, sharedId]);

	// Render cap keyed by the catalog URL and filter signature: any change starts
	// again from the first chunk, "Show more" extends the current signature only.
	const filterKey = [held.data.catalogUrl, query, category, sort, author?.key ?? "", collectionId ?? ""].join(
		"\u0000",
	);
	// Adjusting state during render (React's pattern for derived resets): a
	// filter or catalog URL change — including returning to a previously expanded
	// filter — starts again from the first chunk.
	if (visibleState.key !== filterKey) {
		setVisibleState({ key: filterKey, count: RENDER_PAGE_SIZE });
		if (liveAnnouncement !== "") setLiveAnnouncement("");
	}
	const visibleCount = visibleState.key === filterKey ? visibleState.count : RENDER_PAGE_SIZE;
	const visible = filtered.slice(0, visibleCount);
	const remainingCount = filtered.length - visible.length;
	const nextChunkCount = Math.min(RENDER_PAGE_SIZE, remainingCount);

	useEffect(() => {
		const targetId = pendingFocusIdRef.current;
		if (targetId === undefined) return;
		pendingFocusIdRef.current = undefined;
		const cards = listRef.current?.querySelectorAll<HTMLElement>("[data-marketplace-plugin]");
		const target = cards ? Array.from(cards).find((el) => el.dataset.marketplacePlugin === targetId) : undefined;
		target?.focus();
	});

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
				prev.map((p) =>
					p.id === plugin.id
						? { ...p, installed: true, installedSource: res.value.source, installedVersion: undefined }
						: p,
				),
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
					p.installedSource === source
						? { ...p, installed: false, installedSource: undefined, installedVersion: undefined }
						: p,
				),
			);
			setStatusNote(`${plugin.name}: ${t("removeSuccess")}`);
		}
	};

	const handleUpdate = async (plugin: CatalogPlugin) => {
		if (edit === undefined || busyId !== undefined || !plugin.installedSource) return;
		const source = plugin.installedSource;
		setBusyId(plugin.id);
		setStatusNote(undefined);
		const res = await mutateAction.run((ctx) => edit.updatePlugin({ source }, ctx));
		setBusyId(undefined);
		if (res.kind === "done") {
			setPlugins((prev) =>
				prev.map((p) => (p.installedSource === source ? { ...p, installedVersion: undefined } : p)),
			);
			setStatusNote(`${plugin.name}: ${t("updateSuccess")}`);
			await loadCatalog(false);
		}
	};

	/** Install catalog plugins one by one; one failure never aborts the rest. */
	const installMany = async (
		targets: readonly CatalogPlugin[],
		onProgress: (progress: { currentName: string; done: number; total: number } | undefined) => void,
	): Promise<{ installed: number; failures: string[] }> => {
		const failures: string[] = [];
		let installed = 0;
		if (edit === undefined) return { installed, failures };
		for (const [index, plugin] of targets.entries()) {
			setBusyId(plugin.id);
			onProgress({ currentName: plugin.name, done: index, total: targets.length });
			const res = await mutateAction.run((ctx) =>
				edit.installPlugin({ id: plugin.id, repoUrl: plugin.repoUrl, installCmd: plugin.installCmd }, ctx),
			);
			if (res.kind === "done") {
				installed++;
				setPlugins((prev) =>
					prev.map((p) =>
						p.id === plugin.id
							? { ...p, installed: true, installedSource: res.value.source, installedVersion: undefined }
							: p,
					),
				);
			} else {
				failures.push(`${plugin.name}: ${res.kind === "failed" ? res.error : "busy"}`);
			}
		}
		setBusyId(undefined);
		onProgress(undefined);
		return { installed, failures };
	};

	const handleInstallAll = async (targets: readonly CatalogPlugin[]) => {
		if (edit === undefined || busyId !== undefined || installAll !== undefined || collection === undefined) return;

		if (targets.length === 0) return;
		setStatusNote(undefined);
		const { installed, failures } = await installMany(targets, setInstallAll);
		const summary = `${installed}/${targets.length} ${t("installAllSummary")} ${collection.title}.`;
		setStatusNote(failures.length === 0 ? summary : `${summary}\n${t("installAllFailed")}:\n${failures.join("\n")}`);
	};

	const handleGenerateSubmission = () => {
		const result = buildSubmission(
			publishFields,
			categories.map(([cat]) => cat),
			new Set(plugins.map((p) => p.id)),
		);
		if (result.ok) {
			setSubmission(result.submission);
			setPublishErrors([]);
		} else {
			setSubmission(undefined);
			setPublishErrors(result.errors);
		}
	};

	const handleCopy = async (text: string) => {
		setStatusNote((await copyText(text)) ? t("copied") : t("copyFailed"));
	};

	const handleReviewImport = (text: string) => {
		const parsed = parseProfile(text);
		if (!parsed.ok) {
			setImportError(parsed.error);
			setImportPlanIds(undefined);
			return;
		}
		const plan = planImport(parsed.profile, plugins);
		setImportError(undefined);
		setImportPlanIds({
			toInstall: plan.toInstall.map((p) => p.id),
			alreadyInstalled: plan.alreadyInstalled.map((p) => p.id),
			unknownIds: plan.unknownIds,
		});
	};

	const handleProfileFile = async (file: File | undefined) => {
		if (file === undefined) return;
		if (file.size > MAX_PROFILE_CHARS) {
			setImportError(t("profileFileTooLarge"));
			setImportPlanIds(undefined);
			return;
		}
		try {
			const text = await file.text();
			setImportText(text);
			handleReviewImport(text);
		} catch {
			setImportError(t("profileFileUnreadable"));
			setImportPlanIds(undefined);
		}
	};

	const handleConfirmImport = async (targets: readonly CatalogPlugin[]) => {
		if (edit === undefined || busyId !== undefined || profileProgress !== undefined || importPlan === undefined)
			return;

		if (targets.length === 0) return;
		setStatusNote(undefined);
		const { installed, failures } = await installMany(targets, setProfileProgress);
		const summary = `${installed}/${targets.length} ${t("profileSummary")}.`;
		setStatusNote(failures.length === 0 ? summary : `${summary}\n${t("installAllFailed")}:\n${failures.join("\n")}`);
	};

	const clearFilters = (nextCategory: string) => {
		setQuery("");
		setAuthor(undefined);
		setCollectionId(undefined);
		setCategory(nextCategory);
		setFiltersOpen(false);
	};
	const reviewOne = (kind: "install" | "remove" | "update", plugin: CatalogPlugin) =>
		setReview({
			kind,
			targets: [plugin],
			run: () => ({ install: handleInstall, remove: handleRemove, update: handleUpdate })[kind](plugin),
		});
	const activeFilterCount =
		(category !== ALL_CATEGORY ? 1 : 0) + (sort !== "catalog" ? 1 : 0) + (collection !== undefined ? 1 : 0);
	const hasBanners =
		collection !== undefined ||
		(sharedId === undefined && updateCount > 0 && category !== UPDATES_CATEGORY) ||
		author !== undefined ||
		Boolean(statusNote) ||
		Boolean(saveAction.error) ||
		Boolean(catalogAction.error ?? mutateAction.error);

	return (
		<div className={styles.root} data-marketplace-root="">
			{review ? (
				<ActionReview
					kind={review.kind}
					targets={review.targets}
					affected={
						review.kind === "install"
							? []
							: plugins.filter((p) => p.installed && p.installedSource === review.targets[0]?.installedSource)
					}
					busy={busyId !== undefined}
					onCancel={() => setReview(undefined)}
					onConfirm={() => {
						setReview(undefined);
						void review.run();
					}}
				/>
			) : null}
			<div className={styles.header}>
				{sharedId !== undefined ? (
					<div className={styles.sharedHeader}>
						<strong>{t("sharedPlugin")}</strong>
						<button
							className={styles.bannerButton}
							data-marketplace-browse-all=""
							type="button"
							onClick={() => route.replace(undefined)}
						>
							{t("allPlugins")}
						</button>
					</div>
				) : (
					<>
						<Input
							className={styles.searchInput}
							data-marketplace-search=""
							aria-label={t("searchLabel")}
							onValueChange={setQuery}
							placeholder={t("searchPlaceholder")}
							value={query}
						/>
						<div className={styles.primaryActions}>
							<button
								aria-controls={filtersPanelId}
								aria-expanded={filtersOpen}
								className={styles.filtersToggle}
								data-marketplace-filters-toggle=""
								onClick={() => setFiltersOpen((prev) => !prev)}
								type="button"
							>
								<span>{t("filtersToggle")}</span>
								{activeFilterCount > 0 ? (
									<span className={styles.filtersCount}>{activeFilterCount}</span>
								) : null}
							</button>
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
						<div className={styles.metaSummary}>
							{t("showing")} {visible.length} / {filtered.length} {t("pluginsCount")} · {installedCount}{" "}
							{t("installedCount")}
						</div>
						<div
							className={styles.secondaryControls}
							data-marketplace-secondary-controls=""
							data-open={filtersOpen ? "true" : "false"}
							id={filtersPanelId}
						>
							<div className={styles.selectGroup}>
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
									{saved ? (
										<option value={SAVED_CATEGORY}>
											{t("savedPlugins")} ({saved.size})
										</option>
									) : null}
									<option value={INSTALLED_CATEGORY}>
										{t("installedOnly")} ({installedCount})
									</option>
									<option value={UPDATES_CATEGORY}>
										{t("updatesOnly")} ({updateCount})
									</option>
									<option value={NEW_CATEGORY}>
										{t("newOnly")} ({newCount})
									</option>
									{categories.map(([cat, count]) => (
										<option key={cat} value={cat}>
											{cat} ({count})
										</option>
									))}
								</select>
								<select
									aria-label={t("sortLabel")}
									className={styles.categorySelect}
									data-marketplace-sort=""
									onChange={(e) => setSort(e.target.value)}
									value={sort}
								>
									<option value="catalog">{t("sortCatalog")}</option>
									<option value="name">{t("sortName")}</option>
									<option value="version">{t("sortVersion")}</option>
									<option value="installed">{t("sortInstalled")}</option>
								</select>
							</div>

							<div className={styles.metaExtras}>
								<span>
									{t("updatedLabel")} {formatRelativeAge(fetchedAt, t("justNow"), t("never"))} (auto every{" "}
									{held.data.refreshHours}h)
								</span>
								<span className={styles.panelToggles}>
									<button
										aria-pressed={panel === "publish"}
										className={styles.bannerButton}
										data-marketplace-publish-toggle=""
										onClick={() => {
											setPanel(panel === "publish" ? undefined : "publish");
											setFiltersOpen(false);
										}}
										type="button"
									>
										{t("publishToggle")}
									</button>
									<button
										aria-pressed={panel === "profiles"}
										className={styles.bannerButton}
										data-marketplace-profiles-toggle=""
										onClick={() => {
											setPanel(panel === "profiles" ? undefined : "profiles");
											setFiltersOpen(false);
										}}
										type="button"
									>
										{t("profilesToggle")}
									</button>
								</span>
							</div>

							<div className={styles.collectionRow} data-marketplace-collections="">
								<button
									aria-pressed={collection === undefined}
									className={`${styles.collectionChip} ${collection === undefined ? styles.collectionChipActive : ""}`}
									data-marketplace-collection="__all__"
									onClick={() => setCollectionId(undefined)}
									type="button"
								>
									{t("allPlugins")}
								</button>
								{COLLECTIONS.map((c) => {
									const present = c.pluginIds.filter((id) => plugins.some((p) => p.id === id)).length;
									return (
										<button
											aria-pressed={collectionId === c.id}
											className={`${styles.collectionChip} ${collectionId === c.id ? styles.collectionChipActive : ""}`}
											data-marketplace-collection={c.id}
											key={c.id}
											onClick={() => {
												setCollectionId(collectionId === c.id ? undefined : c.id);
												setFiltersOpen(false);
											}}
											type="button"
										>
											{c.title} ({present})
										</button>
									);
								})}
							</div>
						</div>
					</>
				)}
				{hasBanners ? (
					<div className={styles.bannerStack}>
						{collection !== undefined ? (
							<div className={styles.collectionBanner} data-marketplace-collection-banner="">
								<div className={styles.collectionBannerText}>
									<strong>{collection.title}</strong>
									<span>{collection.blurb}</span>
									<span>
										{collectionInstalled}/{collectionMembers.length} {t("collectionInstalled")}
										{collectionMissing > 0
											? ` · ${collectionMissing} ${collectionMissing === 1 ? t("collectionMissingOne") : t("collectionMissing")}`
											: ""}
									</span>
									{installAll !== undefined ? (
										<span data-marketplace-install-all-progress="">
											{t("installingProgress")} {installAll.currentName} ({installAll.done + 1}/
											{installAll.total})…
										</span>
									) : null}
								</div>
								{edit !== undefined ? (
									<Button
										data-marketplace-install-all=""
										density="compact"
										disabled={
											busyId !== undefined ||
											installAll !== undefined ||
											collectionMembers.every((p) => p.installed)
										}
										hierarchy="secondary"
										onClick={() => {
											const targets = collectionMembers.filter((p) => !p.installed);
											setReview({ kind: "install", targets, run: () => handleInstallAll(targets) });
										}}
										type="button"
									>
										{collectionMembers.every((p) => p.installed) ? t("allInstalled") : t("installAll")}
									</Button>
								) : null}
								<button
									className={styles.bannerButton}
									data-marketplace-clear-collection=""
									onClick={() => setCollectionId(undefined)}
									type="button"
								>
									{t("showAll")}
								</button>
							</div>
						) : null}

						{sharedId === undefined && updateCount > 0 && category !== UPDATES_CATEGORY ? (
							<div className={styles.updateBanner} data-marketplace-updates-banner="">
								<span>
									{updateCount} {updateCount === 1 ? t("updateBannerOne") : t("updatesBanner")}
								</span>
								<button
									className={styles.bannerButton}
									data-marketplace-view-updates=""
									onClick={() => clearFilters(UPDATES_CATEGORY)}
									type="button"
								>
									{t("viewUpdates")}
								</button>
							</div>
						) : null}

						{author !== undefined ? (
							<div className={styles.authorBanner} data-marketplace-author-banner="">
								<span>
									{t("pluginsBy")} <strong>{author.name}</strong> ({authorCount})
								</span>
								{author.github !== undefined && /^https:\/\/github\.com\//i.test(author.github) ? (
									<a href={author.github} rel="noopener noreferrer" target="_blank">
										{t("authorGithub")}
									</a>
								) : null}
								<button
									className={styles.bannerButton}
									data-marketplace-clear-author=""
									onClick={() => setAuthor(undefined)}
									type="button"
								>
									{t("showAll")}
								</button>
							</div>
						) : null}

						{statusNote ? (
							<div className={styles.statusBanner} data-marketplace-status="" aria-live="polite">
								{statusNote}
							</div>
						) : null}
						<ErrorLine text={catalogAction.error ?? mutateAction.error ?? saveAction.error} />
					</div>
				) : null}
			</div>

			<div className={styles.scrollArea} data-marketplace-list="" ref={listRef}>
				{panel === "publish" ? (
					<section className={styles.panel} data-marketplace-publish-panel="">
						<div className={styles.panelHead}>
							<h2 className={styles.panelTitle}>{t("publishTitle")}</h2>
							<button className={styles.bannerButton} onClick={() => setPanel(undefined)} type="button">
								{t("closePanel")}
							</button>
						</div>
						<p className={styles.panelIntro}>{t("publishIntro")}</p>
						<div className={styles.formGrid}>
							{(
								[
									["name", t("publishName")],
									["id", t("publishId")],
									["description", t("publishDescription")],
									["repoUrl", t("publishRepoUrl")],
									["installCmd", t("publishInstallCmd")],
									["authorName", t("publishAuthorName")],
									["authorGithub", t("publishAuthorGithub")],
									["version", t("publishVersion")],
								] as const
							).map(([field, label]) => (
								<label className={styles.formField} key={field}>
									<span>{label}</span>
									<input
										className={styles.formInput}
										data-publish-field={field}
										onChange={(e) => setPublishFields((prev) => ({ ...prev, [field]: e.target.value }))}
										type="text"
										value={publishFields[field]}
									/>
								</label>
							))}
							<label className={styles.formField}>
								<span>{t("publishCategory")}</span>
								<select
									className={styles.formInput}
									data-publish-field="category"
									onChange={(e) => setPublishFields((prev) => ({ ...prev, category: e.target.value }))}
									value={publishFields.category}
								>
									<option value="">—</option>
									{categories.map(([cat]) => (
										<option key={cat} value={cat}>
											{cat}
										</option>
									))}
								</select>
							</label>
						</div>
						<div className={styles.panelActions}>
							<Button
								data-marketplace-publish-generate=""
								density="compact"
								hierarchy="secondary"
								onClick={handleGenerateSubmission}
								type="button"
							>
								{t("publishGenerate")}
							</Button>
						</div>
						{publishErrors.length > 0 ? (
							<ul className={styles.errorList} data-marketplace-publish-errors="">
								{publishErrors.map((error) => (
									<li key={error}>{error}</li>
								))}
							</ul>
						) : null}
						{submission !== undefined ? (
							<div data-marketplace-publish-result="">
								<label className={styles.formField}>
									<span>{t("publishJsonLabel")}</span>
									<textarea
										className={styles.codeArea}
										data-marketplace-publish-json=""
										readOnly
										rows={8}
										value={submission.jsonText}
									/>
								</label>
								<label className={styles.formField}>
									<span>{t("publishRowLabel")}</span>
									<textarea
										className={styles.codeArea}
										data-marketplace-publish-row=""
										readOnly
										rows={3}
										value={submission.readmeRow}
									/>
								</label>
								<div className={styles.panelActions}>
									<button
										className={styles.bannerButton}
										data-marketplace-publish-copy-json=""
										onClick={() => void handleCopy(submission.jsonText)}
										type="button"
									>
										{t("publishCopyJson")}
									</button>
									<button
										className={styles.bannerButton}
										data-marketplace-publish-copy-row=""
										onClick={() => void handleCopy(submission.readmeRow)}
										type="button"
									>
										{t("publishCopyRow")}
									</button>
									<a
										className={styles.panelLink}
										data-marketplace-publish-issue=""
										href={submission.issueUrl}
										rel="noopener noreferrer"
										target="_blank"
									>
										{t("publishIssueLink")}
									</a>
									<a
										className={styles.panelLink}
										href={submission.editJsonUrl}
										rel="noopener noreferrer"
										target="_blank"
									>
										{t("publishEditJson")}
									</a>
									<a
										className={styles.panelLink}
										href={submission.editReadmeUrl}
										rel="noopener noreferrer"
										target="_blank"
									>
										{t("publishEditReadme")}
									</a>
								</div>
							</div>
						) : null}
					</section>
				) : null}

				{panel === "profiles" ? (
					<section className={styles.panel} data-marketplace-profiles-panel="">
						<div className={styles.panelHead}>
							<h2 className={styles.panelTitle}>{t("profilesTitle")}</h2>
							<button className={styles.bannerButton} onClick={() => setPanel(undefined)} type="button">
								{t("closePanel")}
							</button>
						</div>
						<p className={styles.panelIntro}>{t("profilesIntro")}</p>
						<label className={styles.formField}>
							<span>
								{t("profileExportLabel")} ({installedCount})
							</span>
							<textarea
								className={styles.codeArea}
								data-marketplace-profile-export=""
								readOnly
								rows={6}
								value={profileExportText}
							/>
						</label>
						{installedCount === 0 ? <p className={styles.panelIntro}>{t("profileNoneInstalled")}</p> : null}
						<div className={styles.panelActions}>
							<button
								className={styles.bannerButton}
								data-marketplace-profile-copy=""
								onClick={() => void handleCopy(profileExportText)}
								type="button"
							>
								{t("profileCopy")}
							</button>
							<button
								className={styles.bannerButton}
								data-marketplace-profile-download=""
								onClick={() => downloadText("pi-roam-marketplace-profile.json", profileExportText)}
								type="button"
							>
								{t("profileDownload")}
							</button>
						</div>
						<label className={styles.formField}>
							<span>{t("profileImportLabel")}</span>
							<textarea
								className={styles.codeArea}
								data-marketplace-profile-import=""
								onChange={(e) => {
									setImportText(e.target.value);
									setImportPlanIds(undefined);
									setImportError(undefined);
								}}
								placeholder={t("profileImportPlaceholder")}
								rows={6}
								value={importText}
							/>
						</label>
						<div className={styles.panelActions}>
							<input
								accept="application/json,.json"
								className={styles.fileInput}
								data-marketplace-profile-file=""
								onChange={(e) => void handleProfileFile(e.target.files?.[0])}
								type="file"
							/>
							<Button
								data-marketplace-profile-review=""
								density="compact"
								hierarchy="secondary"
								onClick={() => handleReviewImport(importText)}
								type="button"
							>
								{t("profileReview")}
							</Button>
						</div>
						{importError !== undefined ? (
							<p className={styles.errorText} data-marketplace-profile-error="">
								{importError}
							</p>
						) : null}
						{importPlan !== undefined ? (
							<div className={styles.planBox} data-marketplace-profile-plan="">
								<strong>{t("profilePlanTitle")}</strong>
								<p>
									{t("profileToInstall")} ({importPlan.toInstall.length}):{" "}
									{importPlan.toInstall.map((p) => `${p.name} (${p.id})`).join(", ") || "—"}
								</p>
								<p>
									{t("profileAlreadyInstalled")} ({importPlan.alreadyInstalled.length}):{" "}
									{importPlan.alreadyInstalled.map((p) => `${p.name} (${p.id})`).join(", ") || "—"}
								</p>
								<p>
									{t("profileUnknown")} ({importPlan.unknownIds.length}):{" "}
									{importPlan.unknownIds.join(", ") || "—"}
								</p>
								{profileProgress !== undefined ? (
									<p data-marketplace-profile-progress="">
										{t("installingProgress")} {profileProgress.currentName} ({profileProgress.done + 1}/
										{profileProgress.total})…
									</p>
								) : null}
								{importPlan.toInstall.length === 0 ? (
									<p>{t("profileNothingToInstall")}</p>
								) : edit !== undefined ? (
									<Button
										data-marketplace-profile-confirm=""
										density="compact"
										disabled={busyId !== undefined || profileProgress !== undefined}
										hierarchy="secondary"
										onClick={() => {
											const targets = importPlan.toInstall;
											setReview({ kind: "install", targets, run: () => handleConfirmImport(targets) });
										}}
										type="button"
									>
										{t("profileConfirm")} ({importPlan.toInstall.length})
									</Button>
								) : null}
							</div>
						) : null}
					</section>
				) : null}

				{category === UPDATES_CATEGORY && filtered.length > 0 ? (
					<UpdateReview
						plugins={plugins}
						matches={visible}
						busy={busyId !== undefined}
						onReview={edit ? (plugin) => reviewOne("update", plugin) : undefined}
					/>
				) : null}
				{category === SAVED_CATEGORY && fetchedAt !== undefined && unavailable.length > 0 ? (
					<div className={styles.panel}>
						<strong>{t("savedMissing")}</strong>
						{unavailable.map((id) => (
							<div key={id} className={styles.reviewActions}>
								<code>{id}</code>
								<button type="button" disabled={saveAction.pending} onClick={() => void toggleSave(id)}>
									{t("unsave")}
								</button>
							</div>
						))}
					</div>
				) : null}
				{catalogAction.pending && plugins.length === 0 ? (
					<div className={styles.placeholder}>{t("loading")}</div>
				) : filtered.length === 0 ? (
					<div className={styles.placeholder}>
						{sharedId !== undefined ? `${t("sharedMissing")} ${sharedId}` : t("noMatches")}
						{sharedId === undefined && plugins.length > 0 ? (
							<button
								className={styles.bannerButton}
								data-marketplace-reset=""
								type="button"
								onClick={() => {
									clearFilters(ALL_CATEGORY);
									setSort("catalog");
									listRef.current?.parentElement
										?.querySelector<HTMLInputElement>("[data-marketplace-search]")
										?.focus();
								}}
							>
								{t("clearFilters")}
							</button>
						) : null}
					</div>
				) : (
					<div className={styles.grid}>
						{visible.map((plugin) => {
							const isBusy = busyId === plugin.id;
							const updateAvailable = hasUpdate(plugin);
							return (
								<article
									className={`${styles.card} ${plugin.installed ? styles.cardInstalled : ""}`}
									data-marketplace-plugin={plugin.id}
									key={plugin.id}
									tabIndex={-1}
								>
									<div className={styles.previewTile} data-marketplace-preview={plugin.id}>
										{plugin.previewUrl?.startsWith(`${PREVIEW_ROUTE}/`) === true &&
										!failedPreviews.has(plugin.id) ? (
											<img
												alt={`${plugin.name} ${t("previewAlt")}`}
												className={styles.previewImg}
												data-marketplace-preview-img=""
												loading="lazy"
												onError={() =>
													setFailedPreviews((prev) => {
														const next = new Set(prev);
														next.add(plugin.id);
														return next;
													})
												}
												src={plugin.previewUrl}
											/>
										) : (
											<div
												aria-hidden="true"
												className={styles.previewFallback}
												data-marketplace-preview-fallback=""
												style={{ background: fallbackGradient(plugin) }}
											>
												<span className={styles.previewInitials}>{initialsOf(plugin.name)}</span>
											</div>
										)}
									</div>
									<div className={styles.cardBody}>
										<div className={styles.cardTop}>
											<div className={styles.cardTitleGroup}>
												<h3 className={styles.cardTitle}>{plugin.name}</h3>
												<code className={styles.cardId}>{plugin.id}</code>
											</div>
											{updateAvailable ? (
												<span className={styles.updateBadge} data-marketplace-update-badge="">
													<span>
														v{plugin.installedVersion} → v{plugin.version} {t("updateAvailable")}
													</span>
												</span>
											) : plugin.installed ? (
												<span className={styles.installedBadge} data-marketplace-installed-badge="">
													<CheckIcon size={14} />
													<span>{t("installed")}</span>
												</span>
											) : null}
										</div>

										<div className={styles.cardMeta}>
											{plugin.isNew ? (
												<span className={styles.newBadge} data-marketplace-new-badge="">
													{t("newBadge")}
												</span>
											) : null}
											{plugin.version !== undefined ? (
												<span className={styles.versionBadge} data-marketplace-version={plugin.version}>
													v{plugin.version}
												</span>
											) : null}
											<span className={styles.categoryTag}>{plugin.category}</span>
											{sharedId !== undefined ? (
												<span className={styles.authorText}>
													{t("byAuthor")} {plugin.authorName}
												</span>
											) : (
												<button
													className={styles.authorButton}
													data-marketplace-author={authorKey(plugin)}
													onClick={() => {
														if (listRef.current) {
															listRef.current.scrollTop = 0;
															if (listRef.current.parentElement)
																listRef.current.parentElement.scrollTop = 0;
														}
														setAuthor({
															key: authorKey(plugin),
															name: plugin.authorName,
															...(plugin.authorGithub !== undefined
																? { github: plugin.authorGithub }
																: {}),
														});
													}}
													type="button"
												>
													{t("byAuthor")} {plugin.authorName}
												</button>
											)}
											{checkedAge(plugin.checkedAt, t("checkedLabel")) !== undefined ? (
												<span className={styles.checkedText}>
													{checkedAge(plugin.checkedAt, t("checkedLabel"))}
												</span>
											) : null}
										</div>

										<p className={styles.cardDesc}>{plugin.description}</p>
										{plugin.requirements !== undefined ? (
											<p className={styles.requirementsText} data-marketplace-requirements="">
												⚠ {plugin.requirements}
											</p>
										) : null}

										<div className={styles.cardFooter}>
											<div className={styles.cardLinks}>
												{saved ? (
													<button
														className={styles.textAction}
														type="button"
														aria-pressed={saved.has(plugin.id)}
														aria-label={`${t("save")} ${plugin.name}`}
														data-marketplace-save-plugin={plugin.id}
														disabled={saveAction.pending}
														onClick={() => void toggleSave(plugin.id)}
													>
														{saved.has(plugin.id) ? t("savedPlugins") : t("save")}
													</button>
												) : null}
												{publicHref && isValidPluginId(plugin.id) ? (
													<button
														className={styles.textAction}
														type="button"
														data-marketplace-share={plugin.id}
														aria-label={`${t("copyLink")}: ${plugin.name}`}
														onClick={() => void share(plugin.id)}
													>
														{copiedId === plugin.id ? t("copiedShort") : t("copyLink")}
													</button>
												) : null}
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
											</div>
											{edit !== undefined ? (
												<div className={styles.cardActions}>
													{plugin.installed ? (
														<>
															{updateAvailable ? (
																<Button
																	data-marketplace-update={plugin.id}
																	density="compact"
																	disabled={busyId !== undefined || !plugin.installedSource}
																	hierarchy="secondary"
																	onClick={() => reviewOne("update", plugin)}
																	type="button"
																>
																	{isBusy ? t("updating") : t("update")}
																</Button>
															) : null}
															<Button
																data-marketplace-remove={plugin.id}
																density="compact"
																disabled={busyId !== undefined || !plugin.installedSource}
																hierarchy="tertiary"
																onClick={() => reviewOne("remove", plugin)}
																type="button"
															>
																{isBusy ? t("removing") : t("remove")}
															</Button>
														</>
													) : (
														<Button
															data-marketplace-install={plugin.id}
															density="compact"
															disabled={busyId !== undefined}
															hierarchy="secondary"
															onClick={() => reviewOne("install", plugin)}
															type="button"
														>
															{isBusy ? t("installing") : t("install")}
														</Button>
													)}
												</div>
											) : null}
										</div>
									</div>
								</article>
							);
						})}
					</div>
				)}
				{remainingCount > 0 ? (
					<div className={styles.showMoreRow}>
						<Button
							data-marketplace-show-more=""
							density="compact"
							hierarchy="secondary"
							onClick={() => {
								const firstAppended = filtered[visible.length];
								const nextCount = visible.length + nextChunkCount;
								pendingFocusIdRef.current = firstAppended?.id;
								setVisibleState({ key: filterKey, count: nextCount });
								setLiveAnnouncement(
									`${t("loadedMorePrefix")} ${nextChunkCount} ${t("morePlugins")}. ${t("showing")} ${nextCount} / ${filtered.length} ${t("pluginsCount")}.`,
								);
							}}
							type="button"
						>
							{nextChunkCount < remainingCount
								? `${t("showMore")} (${nextChunkCount} ${t("morePlugins")}, ${remainingCount} ${t("remainingPlugins")})`
								: `${t("showMore")} (${remainingCount} ${t("morePlugins")})`}
						</Button>
					</div>
				) : null}
				<div aria-atomic="true" aria-live="polite" data-marketplace-live="" className={styles.liveAnnouncement}>
					{liveAnnouncement}
				</div>
			</div>
		</div>
	);
}
