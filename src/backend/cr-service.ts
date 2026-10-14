import { CrRepo } from './cr-repo';
import { Budget, ChangeRequest, PurchaseAgreement, ReqUser } from './cr.types';
import { CrStatus, CrAction } from './cr.enums';
import { assertTransition } from './cr-state-machine';
import { computeTotals } from './cr-totals';
import { round2 } from './money.util';
import { Errors } from './errors';

/**
 * Orchestrates CR actions and owns the rules the UI is not trusted with:
 *  - legal transitions only; terminal states immutable (every status change goes through `transition`,
 *    which delegates to `assertTransition`),
 *  - each action requires the matching `cr_{action}_{scope}` policy,
 *  - `apply` books the delta against the budget and never lets it go over,
 *  - every successful action appends an audit entry and bumps `version`.
 */
export class CrService {
	constructor(
		private readonly repo: CrRepo,
		private readonly agreements: Map<string, PurchaseAgreement>,
		private readonly budgets: Map<string, Budget>,
	) {}

	private hasAny(u: ReqUser, prefixes: string[]): boolean {
		return prefixes.some((p) => u.policies.includes(p));
	}
	private isUpdater(u: ReqUser) {
		return this.hasAny(u, ['cr_u_u', 'cr_u_w', 'cr_u_o']);
	}
	private isApprover(u: ReqUser) {
		return this.hasAny(u, ['cr_a_u', 'cr_a_w', 'cr_a_o']);
	}
	private isApplier(u: ReqUser) {
		return this.hasAny(u, ['cr_x_u', 'cr_x_w', 'cr_x_o']);
	}

	private getOrThrow(user: ReqUser, id: string): ChangeRequest {
		const cr = this.repo.findOne(user, id);
		if (!cr) throw Errors.notFound(`CR ${id} not found`);
		return cr;
	}

	private transition(cr: ChangeRequest, to: CrStatus, action: CrAction, byUserId: string, at: string, note?: string): void {
		assertTransition(cr.status, to);
		cr.status = to;
		cr.audit = [...cr.audit, { action, byUserId, at, note }];
		cr.version += 1;
	}

	private refreshTotals(cr: ChangeRequest): void {
		const agreement = this.agreements.get(cr.agreementId);
		if (!agreement) throw Errors.notFound('Agreement not found');
		cr.totals = computeTotals(agreement, cr);
	}

	submit(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!this.isUpdater(user)) throw Errors.forbidden('Cannot submit');
		this.transition(cr, CrStatus.SUBMITTED, CrAction.SUBMIT, user.id, at);
		return this.repo.save(cr);
	}

	sendForApproval(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!this.isUpdater(user) && !this.isApprover(user)) throw Errors.forbidden('Not allowed');
		if (cr.status === CrStatus.PENDING_APPROVAL) return cr;
		this.refreshTotals(cr);
		this.transition(cr, CrStatus.PENDING_APPROVAL, CrAction.SEND_FOR_APPROVAL, user.id, at);
		return this.repo.save(cr);
	}

	reject(user: ReqUser, id: string, at: string, note?: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!this.isApprover(user)) throw Errors.forbidden('Cannot reject');
		if (cr.status === CrStatus.REJECTED) return cr;
		this.transition(cr, CrStatus.REJECTED, CrAction.REJECT, user.id, at, note);
		return this.repo.save(cr);
	}

	returnToDraft(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!this.isApprover(user)) throw Errors.forbidden('Cannot return');
		this.transition(cr, CrStatus.RETURNED, CrAction.RETURN, user.id, at);
		cr.approvals = [];
		return this.repo.save(cr);
	}

	/**
	 * Approve a pending CR. Re-approving an already APPROVED CR is a no-op rather than an error, matching
	 * `reject`/`sendForApproval`: the client retries across an unreliable seam, and a retry whose first
	 * attempt actually landed should not surface as ILLEGAL_TRANSITION. The guard still rejects approving
	 * from any other status.
	 */
	approve(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!this.isApprover(user)) throw Errors.forbidden('Cannot approve');
		if (cr.status === CrStatus.APPROVED) return cr;
		this.transition(cr, CrStatus.APPROVED, CrAction.APPROVE, user.id, at);
		cr.approvals = [...cr.approvals, { userId: user.id, action: CrAction.APPROVE, at }];
		return this.repo.save(cr);
	}

	/**
	 * Apply an approved CR: book the delta against the agreement's budget and move the CR to the terminal
	 * APPLIED state.
	 *
	 * Unlike `approve` this is NOT idempotent — it moves money, so a second call lands on the terminal
	 * guard and reports TERMINAL_STATE instead of silently returning. Every check runs before the first
	 * mutation: `repo.findOne` hands back the live stored CR, so a throw halfway through would otherwise
	 * leave a partially applied change request behind.
	 */
	apply(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!this.isApplier(user)) throw Errors.forbidden('Cannot apply');
		// Only APPROVED -> APPLIED is legal, so this also enforces "requires APPROVED".
		assertTransition(cr.status, CrStatus.APPLIED);

		const agreement = this.agreements.get(cr.agreementId);
		if (!agreement) throw Errors.notFound('Agreement not found');
		const budget = this.budgets.get(agreement.budgetId);
		if (!budget) throw Errors.notFound(`Budget ${agreement.budgetId} not found`);

		const totals = computeTotals(agreement, cr);
		if (totals.delta > 0 && totals.delta > budget.balance) {
			throw Errors.insufficientBudget(`Budget ${budget.id} has ${budget.balance} available but this change needs ${totals.delta}`);
		}

		// Past this point nothing may throw.
		cr.totals = totals;
		budget.booked = round2(budget.booked + totals.delta);
		budget.balance = round2(budget.balance - totals.delta);
		this.transition(cr, CrStatus.APPLIED, CrAction.APPLY, user.id, at);
		return this.repo.save(cr);
	}

	get(user: ReqUser, id: string): ChangeRequest {
		return this.getOrThrow(user, id);
	}

	list(user: ReqUser): ChangeRequest[] {
		return this.repo.list(user);
	}
}
