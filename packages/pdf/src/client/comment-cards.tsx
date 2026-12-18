import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import { Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { swatchForCommentMark } from "./mark-wire";
import { type HighlightColor, swatchColorClass } from "./palette";

/** Card width in CSS px — also the gutter width reserved on the viewport. */
const COMMENT_CARD_WIDTH_PX = 200;
/** Horizontal gap between the page edge and the rail. */
const COMMENT_CARD_GAP_PX = 8;
const CARD_GAP_PX = 8;
/** text-xs leading-relaxed ≈ 12px × 1.625. */
const CARD_LINE_HEIGHT_PX = 20;
/** Conservative chars per line at w-50 with padding (CJK-heavy notes). */
const CARD_CHARS_PER_LINE = 13;
/** Padding + color-dot row + comment margins. */
const CARD_BASE_HEIGHT_PX = 54;
/** View-mode clamp for the note body. */
const VIEW_COMMENT_LINES = 3;

const COMMENT_CARD_SURFACE_CLASS =
	"group pointer-events-auto absolute select-none rounded-lg border border-white/55 bg-background/88 shadow-[0_10px_28px_rgba(15,23,42,0.16),0_2px_8px_rgba(15,23,42,0.1)] ring-1 ring-black/5 backdrop-blur-xl backdrop-saturate-150 transition-[box-shadow,background-color,transform] duration-150 ease-out hover:z-[7] hover:shadow-[0_16px_36px_rgba(15,23,42,0.2),0_4px_12px_rgba(15,23,42,0.12)] hover:!h-auto supports-backdrop-blur:bg-background/70 dark:border-white/10 dark:shadow-[0_12px_32px_rgba(0,0,0,0.45),0_2px_10px_rgba(0,0,0,0.35)] dark:hover:shadow-[0_18px_40px_rgba(0,0,0,0.55),0_4px_14px_rgba(0,0,0,0.42)] dark:ring-white/10";

type PdfT = PropsLocale<"agentero.pdf">["t"];

type CommentRect = { x: number; y: number; w: number; h: number };

export type CommentMark = {
	id: string;
	kind: string;
	note: string;
	rects: CommentRect[];
	space: "norm" | "pt";
	/** Highlight palette color when present on the mark. */
	color?: HighlightColor;
	/** Vault-relative PNG for a visual region mark. */
	asset?: string;
};

type CommentCardsProps = {
	marks: readonly CommentMark[];
	/** Rendered page height in CSS px. */
	pageHeight: number;
	/** PDF page size at scale 1, used to normalize point-space rects. */
	pageSize: { width: number; height: number };
	onUpdateMark?: (id: string, patch: { comment?: string; color?: HighlightColor }) => Promise<void>;
	onDeleteMark?: (id: string) => Promise<void>;
	t: PdfT;
};

function clampedLines(text: string, max: number): number {
	let lines = 0;
	for (const raw of text.split("\n")) {
		lines += Math.max(1, Math.ceil(raw.length / CARD_CHARS_PER_LINE));
		if (lines >= max) return max;
	}
	return Math.max(1, lines);
}

function estimateHeight(note: string): number {
	return CARD_BASE_HEIGHT_PX + clampedLines(note, VIEW_COMMENT_LINES) * CARD_LINE_HEIGHT_PX;
}

function anchorY(mark: CommentMark, pageSize: { width: number; height: number }): number {
	let top = Number.POSITIVE_INFINITY;
	for (const rect of mark.rects) {
		const y = mark.space === "pt" ? rect.y / pageSize.height : rect.y;
		if (y < top) top = y;
	}
	return Number.isFinite(top) ? top : 0;
}

/**
 * One margin card per current-page mark that has a note or a crop, pinned to
 * the page's right edge with lightweight inline edit and delete actions.
 */
export function CommentCards({
	marks,
	pageHeight,
	pageSize,
	onUpdateMark,
	onDeleteMark,
	t,
}: CommentCardsProps) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draftNote, setDraftNote] = useState("");
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [errorMsg, setErrorMsg] = useState<{ id: string; text: string } | null>(null);

	// Clear active card states if the referenced mark is removed from `marks`.
	useEffect(() => {
		const ids = new Set(marks.map((m) => m.id));
		if (editingId !== null && !ids.has(editingId)) setEditingId(null);
		if (confirmDeleteId !== null && !ids.has(confirmDeleteId)) setConfirmDeleteId(null);
		if (errorMsg !== null && !ids.has(errorMsg.id)) setErrorMsg(null);
	}, [marks, editingId, confirmDeleteId, errorMsg]);

	// Dismiss delete confirmation on outside click or Escape without racing Confirm `onClick`.
	useEffect(() => {
		if (confirmDeleteId === null) return undefined;
		let pendingClickDismiss: (() => void) | undefined;
		const onPointerDown = (e: PointerEvent): void => {
			const target = e.target instanceof Element ? e.target : null;
			const confirmEl = target?.closest("[data-confirm-delete]");
			if (confirmEl?.getAttribute("data-confirm-delete") === confirmDeleteId) return;
			if (target?.closest("button, a, input, textarea")) {
				if (pendingClickDismiss) window.removeEventListener("click", pendingClickDismiss);
				pendingClickDismiss = () => {
					pendingClickDismiss = undefined;
					setConfirmDeleteId((cur) => (cur === confirmDeleteId ? null : cur));
				};
				window.addEventListener("click", pendingClickDismiss, { once: true });
				return;
			}
			setConfirmDeleteId((cur) => (cur === confirmDeleteId ? null : cur));
		};
		const onKeyDown = (e: KeyboardEvent): void => {
			if (e.key === "Escape") setConfirmDeleteId(null);
		};
		window.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("keydown", onKeyDown);
			if (pendingClickDismiss) window.removeEventListener("click", pendingClickDismiss);
		};
	}, [confirmDeleteId]);

	if (pageHeight <= 0 || pageSize.height <= 0) return null;
	const sorted = marks
		.filter((mark) => (mark.note.trim() !== "" || mark.asset !== undefined) && mark.rects.length > 0)
		.map((mark) => ({ mark, anchor: anchorY(mark, pageSize) }))
		.sort((a, b) => a.anchor - b.anchor || a.mark.id.localeCompare(b.mark.id));
	if (sorted.length === 0) return null;

	const laid = sorted.map((item) => ({
		id: item.mark.id,
		kind: item.mark.kind,
		color: item.mark.color,
		note: item.mark.note,
		asset: item.mark.asset,
		heightPx: estimateHeight(item.mark.note) + (item.mark.asset === undefined ? 0 : 92),
		topPx: item.anchor * pageHeight,
	}));
	for (let i = 0; i < laid.length; i += 1) {
		const prev = laid[i - 1];
		const card = laid[i];
		if (card === undefined) continue;
		card.topPx = Math.max(card.topPx, prev ? prev.topPx + prev.heightPx + CARD_GAP_PX : 0);
	}
	for (let i = laid.length - 1; i >= 0; i -= 1) {
		const card = laid[i];
		const next = laid[i + 1];
		if (card === undefined) continue;
		const maxTop = next
			? next.topPx - CARD_GAP_PX - card.heightPx
			: pageHeight - card.heightPx;
		card.topPx = Math.max(0, Math.min(card.topPx, maxTop));
	}

	const startEdit = (id: string, note: string): void => {
		setConfirmDeleteId(null);
		setErrorMsg(null);
		setEditingId(id);
		setDraftNote(note);
	};

	const commitEdit = async (id: string): Promise<void> => {
		if (!onUpdateMark || busyId !== null) return;
		setBusyId(id);
		try {
			await onUpdateMark(id, { comment: draftNote.trim() });
			setEditingId(null);
			setErrorMsg(null);
		} catch (err) {
			setErrorMsg({
				id,
				text: err instanceof Error && err.message !== "" ? err.message : String(err),
			});
		} finally {
			setBusyId(null);
		}
	};

	const commitDelete = async (id: string): Promise<void> => {
		if (!onDeleteMark || busyId !== null) return;
		setBusyId(id);
		try {
			await onDeleteMark(id);
			setConfirmDeleteId((cur) => (cur === id ? null : cur));
			setEditingId((cur) => (cur === id ? null : cur));
			setErrorMsg(null);
		} catch (err) {
			setErrorMsg({
				id,
				text: err instanceof Error && err.message !== "" ? err.message : String(err),
			});
		} finally {
			setBusyId(null);
		}
	};

	return (
		<>
			{laid.map((card) => {
				const editing = editingId === card.id;
				const confirming = confirmDeleteId === card.id;
				const busy = busyId !== null;
				const cardError = errorMsg?.id === card.id ? errorMsg.text : "";
				const interactive = editing || confirming;
				return (
					<div
						key={card.id}
						data-pdf-chrome
						data-comment-card={card.id}
						onPointerDown={(e) => { e.stopPropagation(); }}
						onMouseDown={(e) => { e.stopPropagation(); }}
						className={cn(
							COMMENT_CARD_SURFACE_CLASS,
							interactive && "z-[9] !h-auto",
						)}
						style={{
							left: `calc(100% + ${COMMENT_CARD_GAP_PX}px)`,
							top: card.topPx,
							width: COMMENT_CARD_WIDTH_PX,
							height: interactive ? "auto" : card.heightPx,
							minHeight: card.heightPx,
						}}
						aria-label={t("comment")}
					>
						<div
							className={cn(
								"h-full overflow-hidden rounded-[inherit] px-2.5 py-2 group-hover:overflow-visible",
								interactive && "overflow-visible",
							)}
						>
							<div className="max-h-[70vh] overflow-y-auto">
								<div className="flex items-center justify-between gap-1">
									<span
										className={cn(
											"block size-2 shrink-0 rounded-full",
											swatchColorClass(swatchForCommentMark(card)),
										)}
										aria-hidden
									/>
									{onUpdateMark || onDeleteMark ? (
										<div
											className={cn(
												"flex shrink-0 items-center gap-0.5 transition-opacity",
												interactive
													? "opacity-100"
													: "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
											)}
										>
											{onUpdateMark ? (
												<Button
													type="button"
													size="icon-xs"
													variant="ghost"
													className="size-5 text-muted-foreground hover:text-foreground"
													aria-label={t("annotationsEdit")}
													title={t("annotationsEdit")}
													disabled={busy}
													onClick={() => { startEdit(card.id, card.note); }}
												>
													<Pencil className="size-2.5" aria-hidden />
												</Button>
											) : null}
											{onDeleteMark ? (
												confirming ? (
													<Button
														type="button"
														size="xs"
														variant="destructive"
														// eslint-disable-next-line jsx-a11y/no-autofocus
														autoFocus
														data-confirm-delete={card.id}
														aria-label={t("annotationsConfirmDelete")}
														disabled={busy}
														onMouseDown={(e) => { e.preventDefault(); }}
														onBlur={(e) => {
															if (!busy && e.relatedTarget !== null) {
																setConfirmDeleteId((cur) => (cur === card.id ? null : cur));
															}
														}}
														onKeyDown={(e) => {
															if (e.key === "Escape") {
																e.preventDefault();
																setConfirmDeleteId(null);
															}
														}}
														onClick={() => { void commitDelete(card.id); }}
														className="h-5 px-1.5 text-[10px]"
													>
														{t("annotationsConfirmDelete")}
													</Button>
												) : (
													<Button
														type="button"
														size="icon-xs"
														variant="ghost"
														className="size-5 text-muted-foreground hover:text-destructive"
														aria-label={t("annotationsDelete")}
														title={t("annotationsDelete")}
														disabled={busy}
														onClick={() => {
															setEditingId(null);
															setErrorMsg(null);
															setConfirmDeleteId(card.id);
														}}
													>
														<Trash2 className="size-2.5" aria-hidden />
													</Button>
												)
											) : null}
										</div>
									) : null}
								</div>
								{card.asset === undefined ? null : (
									<img
										src={card.asset}
										alt=""
										loading="lazy"
										className="mt-1 max-h-20 w-full rounded border border-border/50 object-cover object-top"
									/>
								)}
								{cardError !== "" ? (
									<p role="alert" className="m-0 mt-1 text-[11px] text-destructive">
										{cardError}
									</p>
								) : null}
								{editing ? (
									<div className="mt-1.5 flex flex-col gap-1">
										<textarea
											// eslint-disable-next-line jsx-a11y/no-autofocus
											autoFocus
											rows={3}
											aria-label={t("annotationsEdit")}
											value={draftNote}
											disabled={busy}
											onChange={(e) => { setDraftNote(e.target.value); }}
											onKeyDown={(e) => {
												if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
													e.preventDefault();
													void commitEdit(card.id);
												} else if (e.key === "Escape") {
													e.preventDefault();
													setEditingId(null);
													setErrorMsg(null);
												}
											}}
											className="w-full select-text resize-none rounded border border-border bg-background p-1.5 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
										/>
										<div className="flex justify-end gap-1">
											<Button
												type="button"
												size="xs"
												variant="ghost"
												disabled={busy}
												onClick={() => {
													setEditingId(null);
													setErrorMsg(null);
												}}
												className="h-5 px-1.5 text-[11px]"
											>
												{t("bookmarkCancel")}
											</Button>
											<Button
												type="button"
												size="xs"
												disabled={busy}
												onClick={() => { void commitEdit(card.id); }}
												className="h-5 px-1.5 text-[11px]"
											>
												{t("save")}
											</Button>
										</div>
									</div>
								) : (
									<div
										className={cn(
											"mt-1 max-h-[3.75rem] overflow-hidden break-words text-sm leading-relaxed whitespace-pre-wrap text-foreground/80 group-hover:max-h-none group-hover:overflow-x-auto",
										)}
									>
										{card.note}
									</div>
								)}
							</div>
						</div>
					</div>
				);
			})}
		</>
	);
}
