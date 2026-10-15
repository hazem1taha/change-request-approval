import { CrStatus } from '../backend/cr.enums';

/**
 * The UI-facing contract of the seam: everything `CrApiClient` hands the Angular side, and nothing else.
 *
 * These are plain data — no backend entities, no classes, no live references into the repo. The UI
 * renders exactly what it gets here and asks `can` what to offer; it never re-derives permissions or
 * reaches past the client for a field this shape does not carry.
 */

/** Mirrors the backend statuses by construction, so the two cannot drift. Display-only on the UI side. */
export type CrStatusView = `${CrStatus}`;

export interface CrTotalsView {
	baselineTotal: number;
	newTotal: number;
	delta: number;
}

export interface CrTimelineEntryView {
	action: string;
	byUserId: string;
	at: string;
	note?: string;
}

/** What the current user may do with this CR right now — computed by the backend, not by the UI. */
export interface CrActionsView {
	approve: boolean;
	reject: boolean;
	apply: boolean;
}

/** Row shape for the list page. */
export interface CrSummaryView {
	id: string;
	title: string;
	status: CrStatusView;
}

export interface CrDetailView extends CrSummaryView {
	totals: CrTotalsView;
	timeline: CrTimelineEntryView[];
	version: number;
	can: CrActionsView;
}

/**
 * Business error codes pass through unchanged; the two extra codes cover failures that never reach the
 * service. The UI branches on `code` and renders `message`.
 */
export type ApiErrorCode =
	| 'FORBIDDEN'
	| 'NOT_FOUND'
	| 'ILLEGAL_TRANSITION'
	| 'TERMINAL_STATE'
	| 'INSUFFICIENT_BUDGET'
	| 'VALIDATION'
	| 'NETWORK'
	| 'UNKNOWN';

export interface ApiError {
	code: ApiErrorCode;
	message: string;
}

export function isApiError(err: unknown): err is ApiError {
	return typeof err === 'object' && err !== null && 'code' in err && 'message' in err;
}
