import { buildApp, T } from '../test-helpers';
import { CrStatus } from './cr.enums';
import { BusinessError, BusinessErrorCode } from './errors';
import { Budget, ChangeRequest } from './cr.types';

/**
 * Backend behaviour for the two actions implemented here: policy gating, the transition guard, the
 * budget path, and the audit trail. The UI-facing half of these rules is covered from the component
 * side in cr-detail.component.spec.ts.
 */

/** Assert a BusinessError with a specific code, which `toThrow` alone cannot express. */
function expectBusinessError(run: () => unknown, code: BusinessErrorCode): BusinessError {
	try {
		run();
	} catch (err) {
		const businessError = err as BusinessError;
		expect(businessError.isBusinessError).toBe(true);
		expect(businessError.code).toBe(code);
		return businessError;
	}
	throw new Error(`Expected a ${code} BusinessError, but nothing was thrown`);
}

function budgetOf(budgets: Map<string, Budget>, id: string): Budget {
	const budget = budgets.get(id);
	if (!budget) throw new Error(`Fixture budget ${id} is missing`);
	return budget;
}

/** A CR that removes a unit from AGR-1, i.e. a negative delta. */
function crWithReducedQuantity(id: string, status: CrStatus): ChangeRequest {
	return {
		id,
		orgCode: 'org-alpha',
		agreementId: 'AGR-1',
		createdBy: 'alice',
		title: 'Drop 1 unit of SKU-A',
		status,
		draftChanges: {
			lineItems: [
				{ sku: 'SKU-A', description: 'Widget A', quantity: 9, unitPrice: 500 },
				{ sku: 'SKU-B', description: 'Widget B', quantity: 30, unitPrice: 100 },
			],
		},
		totals: { baselineTotal: 8000, newTotal: 7500, delta: -500 },
		approvals: [],
		version: 1,
		audit: [],
	};
}

describe('CrService.approve', () => {
	it('moves a pending CR to APPROVED and records the approval and audit entry', () => {
		const { service, users } = buildApp();

		const approved = service.approve(users.mona, 'CR-2', T);

		expect(approved.status).toBe(CrStatus.APPROVED);
		expect(approved.approvals).toEqual([{ userId: 'mona', action: 'APPROVE', at: T }]);
		expect(approved.audit[approved.audit.length - 1]).toMatchObject({ action: 'APPROVE', byUserId: 'mona', at: T });
		expect(approved.version).toBe(2);
	});

	it('refuses a user without an approve policy', () => {
		const { service, users } = buildApp();

		// alice may update CRs (cr_u_u) but holds no cr_a_* policy.
		expectBusinessError(() => service.approve(users.alice, 'CR-2', T), 'FORBIDDEN');
		expect(service.get(users.mona, 'CR-2').status).toBe(CrStatus.PENDING_APPROVAL);
	});

	it('refuses to skip approval from DRAFT', () => {
		const { service, users } = buildApp();

		expectBusinessError(() => service.approve(users.mona, 'CR-1', T), 'ILLEGAL_TRANSITION');
		expect(service.get(users.mona, 'CR-1').status).toBe(CrStatus.DRAFT);
	});

	it('refuses to touch a terminal CR', () => {
		const { service, users } = buildApp();

		expectBusinessError(() => service.approve(users.mona, 'CR-APPLIED', T), 'TERMINAL_STATE');
	});

	it('hides CRs from other orgs behind NOT_FOUND', () => {
		const { service, users } = buildApp();

		// bob is an approver, but in org-beta — CR-2 belongs to org-alpha.
		expectBusinessError(() => service.approve(users.bob, 'CR-2', T), 'NOT_FOUND');
	});

	it('treats a repeated approve as a no-op rather than an error', () => {
		const { service, users } = buildApp();

		service.approve(users.mona, 'CR-2', T);
		const again = service.approve(users.mona, 'CR-2', T);

		expect(again.status).toBe(CrStatus.APPROVED);
		expect(again.approvals).toHaveLength(1);
		expect(again.audit.filter((entry) => entry.action === 'APPROVE')).toHaveLength(1);
		expect(again.version).toBe(2);
	});
});

describe('CrService.apply', () => {
	it('applies an approved CR, books the delta and audits it', () => {
		const { service, users, budgets } = buildApp();
		service.approve(users.mona, 'CR-2', T);

		const applied = service.apply(users.mona, 'CR-2', T);

		expect(applied.status).toBe(CrStatus.APPLIED);
		expect(applied.totals).toEqual({ baselineTotal: 8000, newTotal: 8500, delta: 500 });
		expect(applied.audit[applied.audit.length - 1]).toMatchObject({ action: 'APPLY', byUserId: 'mona', at: T });

		const budget = budgetOf(budgets, 'BUD-1');
		expect(budget.booked).toBe(8500);
		expect(budget.balance).toBe(9500);
		expect(budget.balance).toBe(budget.allocated - budget.booked - budget.spent);
	});

	it('refuses a user without an apply policy', () => {
		const { service, users, budgets } = buildApp();
		service.approve(users.mona, 'CR-2', T);

		expectBusinessError(() => service.apply(users.alice, 'CR-2', T), 'FORBIDDEN');
		expect(service.get(users.mona, 'CR-2').status).toBe(CrStatus.APPROVED);
		expect(budgetOf(budgets, 'BUD-1').balance).toBe(10000);
	});

	it('refuses to apply a CR that was never approved', () => {
		const { service, users } = buildApp();

		expectBusinessError(() => service.apply(users.mona, 'CR-2', T), 'ILLEGAL_TRANSITION');
		expect(service.get(users.mona, 'CR-2').status).toBe(CrStatus.PENDING_APPROVAL);
	});

	it('refuses a delta the budget cannot cover and leaves CR and budget untouched', () => {
		const { service, users, budgets } = buildApp();
		const budget = budgetOf(budgets, 'BUD-1');
		budget.balance = 100; // delta is 500
		service.approve(users.mona, 'CR-2', T);

		const err = expectBusinessError(() => service.apply(users.mona, 'CR-2', T), 'INSUFFICIENT_BUDGET');
		expect(err.message).toContain('500');

		const cr = service.get(users.mona, 'CR-2');
		expect(cr.status).toBe(CrStatus.APPROVED);
		expect(cr.audit.some((entry) => entry.action === 'APPLY')).toBe(false);
		expect(budget.balance).toBe(100);
		expect(budget.booked).toBe(8000);
	});

	it('spends a budget down to exactly zero but no further', () => {
		const { service, users, budgets } = buildApp();
		const budget = budgetOf(budgets, 'BUD-1');
		budget.balance = 500; // exactly the delta
		service.approve(users.mona, 'CR-2', T);

		service.apply(users.mona, 'CR-2', T);

		expect(budget.balance).toBe(0);
	});

	it('releases budget when the delta is negative', () => {
		const { service, repo, users, budgets } = buildApp();
		repo.seed([crWithReducedQuantity('CR-SHRINK', CrStatus.PENDING_APPROVAL)]);
		service.approve(users.mona, 'CR-SHRINK', T);

		const applied = service.apply(users.mona, 'CR-SHRINK', T);

		expect(applied.totals.delta).toBe(-500);
		const budget = budgetOf(budgets, 'BUD-1');
		expect(budget.balance).toBe(10500);
		expect(budget.booked).toBe(7500);
	});

	it('recomputes totals from the agreement instead of trusting the stored ones', () => {
		const { service, repo, users, budgets } = buildApp();
		// A CR whose persisted totals lie about the delta.
		const stale = crWithReducedQuantity('CR-STALE', CrStatus.PENDING_APPROVAL);
		stale.totals = { baselineTotal: 8000, newTotal: 99999, delta: 91999 };
		repo.seed([stale]);
		service.approve(users.mona, 'CR-STALE', T);

		const applied = service.apply(users.mona, 'CR-STALE', T);

		expect(applied.totals).toEqual({ baselineTotal: 8000, newTotal: 7500, delta: -500 });
		expect(budgetOf(budgets, 'BUD-1').balance).toBe(10500);
	});

	it('is not idempotent: a second apply hits the terminal guard and does not double-spend', () => {
		const { service, users, budgets } = buildApp();
		service.approve(users.mona, 'CR-2', T);
		service.apply(users.mona, 'CR-2', T);

		expectBusinessError(() => service.apply(users.mona, 'CR-2', T), 'TERMINAL_STATE');

		const budget = budgetOf(budgets, 'BUD-1');
		expect(budget.balance).toBe(9500);
		expect(budget.booked).toBe(8500);
	});

	it('keeps every successful action in the audit trail in order', () => {
		const { service, users } = buildApp();

		service.approve(users.mona, 'CR-2', T);
		const applied = service.apply(users.mona, 'CR-2', T);

		expect(applied.audit.map((entry) => entry.action)).toEqual(['SUBMIT', 'APPROVE', 'APPLY']);
	});
});
