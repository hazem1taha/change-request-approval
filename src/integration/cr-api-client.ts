import { Injectable } from '@angular/core';
import { ChangeRequest, ReqUser } from '../backend/cr.types';
import { CrService } from '../backend/cr-service';
import { CrRepo } from '../backend/cr-repo';
import { allowedActions } from '../backend/cr-capabilities';
import { BusinessError } from '../backend/errors';
import { buildSeed } from '../backend/seed';
import { ApiError, ApiErrorCode, CrDetailView, CrSummaryView } from './cr-view.model';

/**
 * The API/UI boundary (BFF). The Angular UI talks to this async client; the client calls the in-process
 * backend `CrService` (built over the seeded repo). This stands in for an HTTP layer — same contract,
 * no network.
 *
 * Two jobs beyond plumbing:
 *  - it answers in the UI's own vocabulary (`CrSummaryView` / `CrDetailView`), never handing out backend
 *    entities. The repo stores live objects, so mapping here also stops the UI holding a reference into
 *    the store.
 *  - it translates failures into `ApiError { code, message }`. A `BusinessError` keeps its code and its
 *    message (those are written for people — "Budget BUD-1 has 100 available but this change needs 500");
 *    anything else becomes NETWORK or UNKNOWN. No backend exception class escapes.
 *
 * `can` on the detail view comes from `allowedActions`, the same module `CrService` reads its policy
 * checks from — the UI cannot offer an action the service would refuse.
 *
 * `latencyMs`/`failNext` let the UI exercise loading and error handling.
 */
@Injectable({ providedIn: 'root' })
export class CrApiClient {
	latencyMs = 0;
	failNext = false;
	private readonly service: CrService;

	constructor() {
		const seed = buildSeed();
		const repo = new CrRepo();
		repo.seed(seed.changeRequests);
		this.service = new CrService(repo, seed.agreements, seed.budgets);
	}

	private settle<T>(produce: () => T): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			setTimeout(() => {
				if (this.failNext) {
					this.failNext = false;
					reject(this.toApiError(new Error('Network error')));
					return;
				}
				try {
					resolve(produce());
				} catch (err) {
					reject(this.toApiError(err));
				}
			}, this.latencyMs);
		});
	}

	private toApiError(err: unknown): ApiError {
		if (err instanceof BusinessError) {
			return { code: err.code as ApiErrorCode, message: err.message };
		}
		if (err instanceof Error && err.message === 'Network error') {
			return { code: 'NETWORK', message: 'Could not reach the service. Please try again.' };
		}
		return { code: 'UNKNOWN', message: 'Something went wrong. Please try again.' };
	}

	private toSummary(cr: ChangeRequest): CrSummaryView {
		return { id: cr.id, title: cr.title, status: cr.status };
	}

	private toDetail(user: ReqUser, cr: ChangeRequest): CrDetailView {
		return {
			...this.toSummary(cr),
			totals: { ...cr.totals },
			timeline: cr.audit.map((entry) => ({ ...entry })),
			version: cr.version,
			can: allowedActions(user, cr),
		};
	}

	list(user: ReqUser): Promise<CrSummaryView[]> {
		return this.settle(() => this.service.list(user).map((cr) => this.toSummary(cr)));
	}
	get(user: ReqUser, id: string): Promise<CrDetailView> {
		return this.settle(() => this.toDetail(user, this.service.get(user, id)));
	}
	approve(user: ReqUser, id: string, at: string): Promise<CrDetailView> {
		return this.settle(() => this.toDetail(user, this.service.approve(user, id, at)));
	}
	reject(user: ReqUser, id: string, at: string, note: string): Promise<CrDetailView> {
		return this.settle(() => this.toDetail(user, this.service.reject(user, id, at, note)));
	}
	apply(user: ReqUser, id: string, at: string): Promise<CrDetailView> {
		return this.settle(() => this.toDetail(user, this.service.apply(user, id, at)));
	}
}
