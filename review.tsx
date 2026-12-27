import { useEffect, useId, useRef } from "react";
import type { CatalogPlugin } from "./contract.ts";
import { resolveInstallSpec } from "./install-spec.ts";
import styles from "./marketplace.module.css";

type ActionKind = "install" | "remove" | "update";

type InstallInspection =
	| { ok: true; kind: "npm"; source: string }
	| { ok: true; kind: "git"; source: string }
	| { ok: true; kind: "monorepo"; cloneUrl: string; subpath: string }
	| { ok: false; error: string };

function formatVersion(version: string): string {
	const trimmed = version.trim();
	return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function inspectInstallTarget(plugin: CatalogPlugin): InstallInspection {
	try {
		const spec = resolveInstallSpec(plugin);
		if (spec.kind === "monorepo") {
			return {
				ok: true,
				kind: "monorepo",
				cloneUrl: spec.cloneUrl,
				subpath: spec.subpath,
			};
		}
		if (spec.source.toLowerCase().startsWith("npm:")) {
			return { ok: true, kind: "npm", source: spec.source };
		}
		return { ok: true, kind: "git", source: spec.source };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : "Unsupported install source.",
		};
	}
}

export function ActionReview({
	kind,
	targets,
	affected,
	busy,
	onConfirm,
	onCancel,
}: {
	kind: ActionKind;
	targets: readonly CatalogPlugin[];
	affected: readonly CatalogPlugin[];
	busy: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const dialogRef = useRef<HTMLDialogElement>(null);
	const cancelButtonRef = useRef<HTMLButtonElement>(null);
	const titleId = useId();
	const descriptionId = useId();
	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		if (typeof dialog.showModal === "function") dialog.showModal();
		else dialog.setAttribute("open", "");
		cancelButtonRef.current?.focus({ preventScroll: true });
		dialog.scrollTop = 0;
		return () => dialog.close?.();
	}, []);
	const installItems =
		kind === "install" ? targets.map((plugin) => ({ plugin, inspection: inspectInstallTarget(plugin) })) : [];
	const affectedItems = affected;
	const confirmDisabled = busy || !targets.length || installItems.some((item) => !item.inspection.ok);
	const heading = { install: "Review installation", update: "Review source update", remove: "Remove source?" }[kind];
	const summary =
		kind === "install"
			? "Plugin code runs on your Pi. Review each source before installing. Listed versions may differ from what gets installed."
			: kind === "update"
				? "Updating this source affects all its plugins. Installed and directory versions are shown below."
				: "This removes the source and all its plugins, including these installed directory entries.";
	const confirmLabel = { install: "Install", update: "Update source", remove: "Remove source" }[kind];
	return (
		<dialog
			ref={dialogRef}
			className={styles.reviewDialog}
			aria-labelledby={titleId}
			aria-describedby={descriptionId}
			onCancel={(event) => {
				event.preventDefault();
				onCancel();
			}}
		>
			<h2 id={titleId}>{heading}</h2>
			<p id={descriptionId}>{summary}</p>

			{kind === "install" ? (
				<ul>
					{installItems.map(({ plugin, inspection }) => (
						<li
							key={plugin.id}
							className={styles.reviewItem}
							data-unsupported={inspection.ok ? undefined : "true"}
						>
							<div>
								<strong>{plugin.name}</strong> <code>{plugin.id}</code>
								{plugin.version?.trim() ? (
									<span> {formatVersion(plugin.version)}</span>
								) : (
									<span> (version unlisted)</span>
								)}
							</div>

							{inspection.ok ? (
								inspection.kind === "monorepo" ? (
									<div>
										<div>
											Source (monorepo): <code>{inspection.cloneUrl}</code>
										</div>
										<div>
											Subdirectory: <code>{inspection.subpath}</code>
										</div>
									</div>
								) : (
									<div>
										Source ({inspection.kind === "npm" ? "npm" : "Git"}): <code>{inspection.source}</code>
									</div>
								)
							) : (
								<div role="alert">
									<strong>Unsupported source:</strong> {inspection.error}
								</div>
							)}

							{plugin.requirements?.trim() ? <div>Requirements: {plugin.requirements.trim()}</div> : null}
						</li>
					))}
				</ul>
			) : (
				<ul>
					{affectedItems.map((plugin) => {
						const installedVersion = plugin.installedVersion?.trim()
							? formatVersion(plugin.installedVersion)
							: "unknown";
						const listedVersion = plugin.version?.trim() ? formatVersion(plugin.version) : "unknown";
						const source = plugin.installedSource;

						return (
							<li key={plugin.id} className={styles.reviewItem}>
								<div>
									<strong>{plugin.name}</strong> <code>{plugin.id}</code>
									{kind === "update" ? (
										<span>
											{" "}
											({installedVersion} → {listedVersion})
										</span>
									) : plugin.installedVersion?.trim() ? (
										<span> {installedVersion}</span>
									) : null}
								</div>
								<div>
									Source: <code>{source}</code>
								</div>
							</li>
						);
					})}
				</ul>
			)}

			<div className={styles.reviewActions}>
				<button ref={cancelButtonRef} type="button" data-marketplace-cancel="" disabled={busy} onClick={onCancel}>
					Cancel
				</button>
				<button type="button" data-marketplace-confirm="" disabled={confirmDisabled} onClick={onConfirm}>
					{confirmLabel}
				</button>
			</div>
		</dialog>
	);
}
