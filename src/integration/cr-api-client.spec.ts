import { TestBed } from '@angular/core/testing';
import { CrApiClient } from './cr-api-client';
import { ApiError } from './cr-view.model';
import { users } from '../backend/seed';

/**
 * The seam's own contract, tested from the UI's side of it: what the client hands over, and what a
 * failure looks like by the time the UI sees it. The component specs then rely on this shape.
 */

const T = '2026-03-05T10:00:00.000Z';

function clientFor(): CrApiClient {
	TestBed.configureTestingModule({});
	return TestBed.inject(CrApiClient);
}

/** Capture the rejection of a client call without leaking an unhandled promise. */
async function rejectionOf(promise: Promise<unknown>): Promise<ApiError> {
	try {
		await promise;
	} catch (err) {
		return err as ApiError;
	}
	throw new Error('Expected the client call to reject');
}

describe('CrApiClient view model', () => {
	it('hands the UI only what the view needs', async () => {
		const view = await clientFor().get(users.mona, 'CR-2');

		expect(Object.keys(view).sort()).toEqual(['can', 'id', 'status', 'timeline', 'title', 'totals', 'version']);
		// No backend internals cross the seam.
		expect(view).not.toHaveProperty('audit');
		expect(view).not.toHaveProperty('draftChanges');
		expect(view).not.toHaveProperty('approvals');
		expect(view).not.toHaveProperty('orgCode');
		expect(view).not.toHaveProperty('agreementId');
	});

	it('returns a copy, so the UI cannot write into the store', async () => {
		const client = clientFor();
		const view = await client.get(users.mona, 'CR-2');

		view.title = 'Tampered in the UI';
		view.totals.delta = 999999;
		view.timeline.push({ action: 'FORGED', byUserId: 'nobody', at: T });

		const fresh = await client.get(users.mona, 'CR-2');
		expect(fresh.title).toBe('Add 1 unit of SKU-A');
		expect(fresh.totals.delta).toBe(500);
		expect(fresh.timeline.map((entry) => entry.action)).toEqual(['SUBMIT']);
	});

	it('lists summaries scoped to the caller org', async () => {
		const rows = await clientFor().list(users.mona);

		expect(rows.map((row) => row.id)).toEqual(['CR-1', 'CR-2', 'CR-APPLIED']);
		expect(Object.keys(rows[0]).sort()).toEqual(['id', 'status', 'title']);
	});

	it('reports what the current user may do, recomputed after every action', async () => {
		const client = clientFor();

		expect((await client.get(users.mona, 'CR-2')).can).toEqual({ approve: true, reject: true, apply: false });
		expect((await client.get(users.viewer, 'CR-2')).can).toEqual({ approve: false, reject: false, apply: false });
		expect((await client.get(users.mona, 'CR-1')).can).toEqual({ approve: false, reject: false, apply: false }); // DRAFT
		expect((await client.get(users.mona, 'CR-APPLIED')).can).toEqual({ approve: false, reject: false, apply: false });

		expect((await client.approve(users.mona, 'CR-2', T)).can).toEqual({ approve: false, reject: false, apply: true });
		expect((await client.apply(users.mona, 'CR-2', T)).can).toEqual({ approve: false, reject: false, apply: false });
	});

	it('never offers an action the service would refuse', async () => {
		const client = clientFor();
		// alice can update but not approve; viewer can do neither. Whatever `can` says, the service agrees.
		for (const user of [users.alice, users.viewer]) {
			const view = await client.get(user, 'CR-2');
			expect(view.can.approve).toBe(false);
			expect((await rejectionOf(client.approve(user, 'CR-2', T))).code).toBe('FORBIDDEN');
		}
	});
});

describe('CrApiClient error translation', () => {
	it('turns a business failure into an ApiError, not a backend exception', async () => {
		const err = await rejectionOf(clientFor().approve(users.viewer, 'CR-2', T));

		expect(err).toEqual({ code: 'FORBIDDEN', message: 'Cannot approve' });
		expect(err).not.toBeInstanceOf(Error); // nothing throwable from the backend escapes
	});

	it('keeps the business error code so the UI can branch on it', async () => {
		const client = clientFor();

		expect((await rejectionOf(client.approve(users.mona, 'CR-1', T))).code).toBe('ILLEGAL_TRANSITION');
		expect((await rejectionOf(client.approve(users.mona, 'CR-APPLIED', T))).code).toBe('TERMINAL_STATE');
		expect((await rejectionOf(client.get(users.bob, 'CR-2'))).code).toBe('NOT_FOUND');
	});

	it('translates a transport failure into NETWORK with a message worth showing', async () => {
		const client = clientFor();
		client.failNext = true;

		const err = await rejectionOf(client.get(users.mona, 'CR-2'));

		expect(err.code).toBe('NETWORK');
		expect(err.message).toBe('Could not reach the service. Please try again.');
		// failNext is one-shot: the next call goes through.
		await expect(client.get(users.mona, 'CR-2')).resolves.toMatchObject({ id: 'CR-2' });
	});

	it('resolves no earlier than the configured latency', async () => {
		const client = clientFor();
		client.latencyMs = 40;
		let settled = false;

		const pending = client.get(users.mona, 'CR-2').then(() => (settled = true));
		await new Promise((r) => setTimeout(r, 10));
		expect(settled).toBe(false);

		await pending;
		expect(settled).toBe(true);
	});
});
