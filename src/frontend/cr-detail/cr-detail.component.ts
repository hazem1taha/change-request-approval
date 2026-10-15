import { Component, Input, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { CrApiClient } from '../../integration/cr-api-client';
import { ApiError, CrDetailView, CrTimelineEntryView, isApiError } from '../../integration/cr-view.model';
import { SessionService } from '../../session/session.service';
import { idle, loading, ViewState } from '../view-state';

/**
 * Change Request DETAIL page: loads a CR through the API client and renders its status, totals, timeline
 * and actions.
 *
 * The component holds no domain rules. Which actions are available comes from `can` on the view the
 * client returns — the backend decides, so a button is never offered for something the service would
 * refuse. What is left here is view concerns: one action in flight at a time, a reason before rejecting,
 * and keeping the loaded CR on screen when an action fails.
 */
@Component({
	selector: 'app-cr-detail',
	standalone: true,
	imports: [CommonModule],
	templateUrl: './cr-detail.component.html',
})
export class CrDetailComponent implements OnInit {
	@Input() id!: string;

	state: ViewState<CrDetailView> = idle();
	submitting = false;
	actionError?: string;
	rejectReason = '';

	constructor(private readonly client: CrApiClient, private readonly session: SessionService) {}

	ngOnInit(): void {
		void this.load();
	}

	async load(): Promise<void> {
		this.state = loading();
		this.actionError = undefined;
		try {
			const detail = await this.client.get(this.session.user, this.id);
			this.state = { status: 'loaded', data: detail };
		} catch (err) {
			this.state = { status: 'error', data: null, error: this.messageOf(err) };
		}
	}

	get detail(): CrDetailView | null {
		return this.state.data;
	}

	/** Audit trail for display (read-only). */
	get timeline(): CrTimelineEntryView[] {
		return this.detail?.timeline ?? [];
	}

	onReasonInput(value: string): void {
		this.rejectReason = value;
	}

	get canApprove(): boolean {
		return this.detail?.can.approve === true;
	}

	get canReject(): boolean {
		return this.detail?.can.reject === true;
	}

	get canApply(): boolean {
		return this.detail?.can.apply === true;
	}

	async approve(): Promise<void> {
		await this.runAction(this.canApprove, (id, at) => this.client.approve(this.session.user, id, at));
	}

	async apply(): Promise<void> {
		await this.runAction(this.canApply, (id, at) => this.client.apply(this.session.user, id, at));
	}

	async reject(): Promise<void> {
		const reason = this.rejectReason.trim();
		if (!reason) {
			// Caught here rather than at the seam: an empty box is a form concern, not a failed request.
			this.actionError = 'A reason is required to reject this change request.';
			return;
		}
		const rejected = await this.runAction(this.canReject, (id, at) => this.client.reject(this.session.user, id, at, reason));
		if (rejected) this.rejectReason = '';
	}

	/**
	 * Runs one action through the client and folds the outcome back into the view.
	 *
	 * The `allowed` re-check mirrors the disabled state: the template already prevents the click, this
	 * stops a stale view or a programmatic call from getting through. On failure the previously loaded CR
	 * stays on screen with an inline error — a failed approve must not blank the page.
	 */
	private async runAction(allowed: boolean, act: (id: string, at: string) => Promise<CrDetailView>): Promise<boolean> {
		if (!allowed || this.submitting) return false;
		const requestedId = this.id;
		this.submitting = true;
		this.actionError = undefined;
		try {
			const updated = await act(requestedId, new Date().toISOString());
			// Ignore a response for a CR we have since navigated away from.
			if (this.id !== requestedId) return false;
			this.state = { status: 'loaded', data: updated };
			return true;
		} catch (err) {
			if (this.id !== requestedId) return false;
			this.actionError = this.messageOf(err);
			return false;
		} finally {
			this.submitting = false;
		}
	}

	/** The client promises an ApiError; the fallback is for anything that slips past it. */
	private messageOf(err: unknown): string {
		return isApiError(err) ? (err as ApiError).message : 'Something went wrong. Please try again.';
	}
}
