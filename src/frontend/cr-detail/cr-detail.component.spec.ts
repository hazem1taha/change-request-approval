import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CrDetailComponent } from './cr-detail.component';
import { CrApiClient } from '../../integration/cr-api-client';
import { SessionService } from '../../session/session.service';
import { users } from '../../backend/seed';
import { ReqUser } from '../../backend/cr.types';

/**
 * Rendered behaviour of the detail page: which actions each user is offered on which status, and how the
 * page behaves while an action is in flight, when one fails, and when the reason is missing.
 *
 * These drive the real CrApiClient rather than a mock — the point is the seam, so a test that stubbed it
 * would stop proving anything. `latencyMs`/`failNext` make the slow and failing paths deterministic.
 */

const flush = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function render(user: ReqUser, id: string, configure?: (client: CrApiClient) => void): Promise<ComponentFixture<CrDetailComponent>> {
	TestBed.configureTestingModule({
		imports: [CrDetailComponent],
		providers: [{ provide: SessionService, useValue: { user } }],
	});
	await TestBed.compileComponents();
	configure?.(TestBed.inject(CrApiClient));
	const fixture = TestBed.createComponent(CrDetailComponent);
	fixture.componentInstance.id = id;
	fixture.detectChanges(); // ngOnInit -> load()
	await flush();
	fixture.detectChanges();
	return fixture;
}

/** Let an in-flight action settle and re-render. */
async function settle(fixture: ComponentFixture<CrDetailComponent>, ms = 0): Promise<void> {
	await flush(ms);
	fixture.detectChanges();
}

function button(fixture: ComponentFixture<CrDetailComponent>, selector: string): HTMLButtonElement {
	const el = fixture.nativeElement.querySelector(selector);
	if (!el) throw new Error(`Expected to find ${selector} in the rendered page`);
	return el as HTMLButtonElement;
}

function textOf(fixture: ComponentFixture<CrDetailComponent>, selector: string): string | null {
	return fixture.nativeElement.querySelector(selector)?.textContent?.trim() ?? null;
}

function timelineActions(fixture: ComponentFixture<CrDetailComponent>): string[] {
	return Array.from(fixture.nativeElement.querySelectorAll('.cr-timeline__action')).map(
		(el) => (el as HTMLElement).textContent?.trim() ?? '',
	);
}

describe('CrDetailComponent', () => {
	it('loads and renders the change request title', async () => {
		const fixture = await render(users.mona, 'CR-2'); // CR-2 is PENDING_APPROVAL
		expect(fixture.nativeElement.querySelector('.cr-detail__header h2')).not.toBeNull();
	});

	it('disables Approve for a read-only viewer on a pending CR', async () => {
		const fixture = await render(users.viewer, 'CR-2'); // viewer: cr_r_o only
		const approveBtn: HTMLButtonElement = fixture.nativeElement.querySelector('.cr-actions__approve');
		expect(approveBtn.disabled).toBe(true);
	});
});

describe('CrDetailComponent action availability (permission x status)', () => {
	it('offers approve and reject to an approver on a pending CR, but not apply', async () => {
		const fixture = await render(users.mona, 'CR-2');

		expect(button(fixture, '.cr-actions__approve').disabled).toBe(false);
		expect(button(fixture, '.cr-actions__reject-btn').disabled).toBe(true); // no reason typed yet
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(true); // not APPROVED yet
		expect((fixture.nativeElement.querySelector('.cr-actions__reason') as HTMLTextAreaElement).disabled).toBe(false);
	});

	it('offers nothing to a read-only viewer, while still showing the CR', async () => {
		const fixture = await render(users.viewer, 'CR-2');

		expect(textOf(fixture, '.cr-detail__header h2')).toBe('Add 1 unit of SKU-A');
		expect(button(fixture, '.cr-actions__approve').disabled).toBe(true);
		expect(button(fixture, '.cr-actions__reject-btn').disabled).toBe(true);
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(true);
		expect((fixture.nativeElement.querySelector('.cr-actions__reason') as HTMLTextAreaElement).disabled).toBe(true);
	});

	it('offers nothing on a DRAFT CR, even to an approver', async () => {
		const fixture = await render(users.mona, 'CR-1');

		expect(button(fixture, '.cr-actions__approve').disabled).toBe(true);
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(true);
	});

	it('offers nothing on a terminal CR', async () => {
		const fixture = await render(users.mona, 'CR-APPLIED');

		expect(textOf(fixture, '.cr-status')).toBe('APPLIED');
		expect(button(fixture, '.cr-actions__approve').disabled).toBe(true);
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(true);
		expect(button(fixture, '.cr-actions__reject-btn').disabled).toBe(true);
	});

	it("reports another org's CR as not found rather than exposing it", async () => {
		const fixture = await render(users.bob, 'CR-2'); // bob approves, but in org-beta

		expect(fixture.nativeElement.querySelector('.cr-detail__error')).not.toBeNull();
		expect(textOf(fixture, '.cr-detail__error p')).toContain('not found');
		expect(fixture.nativeElement.querySelector('.cr-detail__header')).toBeNull();
	});
});

describe('CrDetailComponent approve/reject through the client', () => {
	it('approves end to end and re-renders the result', async () => {
		const fixture = await render(users.mona, 'CR-2');

		button(fixture, '.cr-actions__approve').click();
		await settle(fixture);

		expect(textOf(fixture, '.cr-status')).toBe('APPROVED');
		expect(timelineActions(fixture)).toEqual(['SUBMIT', 'APPROVE']);
		expect(fixture.nativeElement.querySelector('.cr-actions__error')).toBeNull();
		// The seam recomputed what is now available: approve is spent, apply has opened up.
		expect(button(fixture, '.cr-actions__approve').disabled).toBe(true);
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(false);
	});

	it('applies an approved CR and lands on the terminal state', async () => {
		const fixture = await render(users.mona, 'CR-2');
		button(fixture, '.cr-actions__approve').click();
		await settle(fixture);

		button(fixture, '.cr-actions__apply').click();
		await settle(fixture);

		expect(textOf(fixture, '.cr-status')).toBe('APPLIED');
		expect(timelineActions(fixture)).toEqual(['SUBMIT', 'APPROVE', 'APPLY']);
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(true);
	});

	it('rejects with a reason and shows the note on the timeline', async () => {
		const fixture = await render(users.mona, 'CR-2');
		const reason = fixture.nativeElement.querySelector('.cr-actions__reason') as HTMLTextAreaElement;

		reason.value = 'Price increase not justified';
		reason.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(button(fixture, '.cr-actions__reject-btn').disabled).toBe(false);

		button(fixture, '.cr-actions__reject-btn').click();
		await settle(fixture);

		expect(textOf(fixture, '.cr-status')).toBe('REJECTED');
		expect(timelineActions(fixture)).toEqual(['SUBMIT', 'REJECT']);
		expect(textOf(fixture, '.cr-timeline__note')).toBe('Price increase not justified');
	});

	it('will not reject without a reason, and does not call the client', async () => {
		const fixture = await render(users.mona, 'CR-2');
		const spy = jest.spyOn(TestBed.inject(CrApiClient), 'reject');

		expect(button(fixture, '.cr-actions__reject-btn').disabled).toBe(true);
		// Bypass the disabled button the way a stale view or a stray call would.
		await fixture.componentInstance.reject();
		fixture.detectChanges();

		expect(spy).not.toHaveBeenCalled();
		expect(textOf(fixture, '.cr-actions__error')).toContain('reason is required');
		expect(textOf(fixture, '.cr-status')).toBe('PENDING_APPROVAL');
	});

	it('ignores whitespace as a reason', async () => {
		const fixture = await render(users.mona, 'CR-2');
		const spy = jest.spyOn(TestBed.inject(CrApiClient), 'reject');

		fixture.componentInstance.onReasonInput('   ');
		await fixture.componentInstance.reject();
		fixture.detectChanges();

		expect(spy).not.toHaveBeenCalled();
		expect(textOf(fixture, '.cr-actions__error')).toContain('reason is required');
	});
});

describe('CrDetailComponent slow and failing responses', () => {
	it('disables the actions while an approve is in flight and re-enables them after', async () => {
		const fixture = await render(users.mona, 'CR-2');
		TestBed.inject(CrApiClient).latencyMs = 50;

		button(fixture, '.cr-actions__approve').click();
		fixture.detectChanges();

		expect(button(fixture, '.cr-actions__approve').disabled).toBe(true);
		expect(textOf(fixture, '.cr-actions__pending')).toBe('Working…');
		expect(textOf(fixture, '.cr-status')).toBe('PENDING_APPROVAL'); // not optimistically changed

		await settle(fixture, 60);

		expect(fixture.nativeElement.querySelector('.cr-actions__pending')).toBeNull();
		expect(textOf(fixture, '.cr-status')).toBe('APPROVED');
	});

	it('keeps the loaded CR on screen when an action fails, and allows a retry', async () => {
		const fixture = await render(users.mona, 'CR-2');
		const client = TestBed.inject(CrApiClient);
		client.failNext = true;

		button(fixture, '.cr-actions__approve').click();
		await settle(fixture);

		expect(textOf(fixture, '.cr-actions__error')).toContain('Could not reach the service');
		expect(textOf(fixture, '.cr-detail__header h2')).toBe('Add 1 unit of SKU-A'); // page not blanked
		expect(textOf(fixture, '.cr-status')).toBe('PENDING_APPROVAL');
		expect(button(fixture, '.cr-actions__approve').disabled).toBe(false); // ready to try again

		// failNext consumed itself; the retry goes through and clears the error.
		button(fixture, '.cr-actions__approve').click();
		await settle(fixture);

		expect(fixture.nativeElement.querySelector('.cr-actions__error')).toBeNull();
		expect(textOf(fixture, '.cr-status')).toBe('APPROVED');
	});

	it('surfaces a refusal from the service when the view has gone stale', async () => {
		const fixture = await render(users.mona, 'CR-2');
		const client = TestBed.inject(CrApiClient);
		button(fixture, '.cr-actions__approve').click();
		await settle(fixture);
		expect(button(fixture, '.cr-actions__apply').disabled).toBe(false);

		// Someone else applies it. This page still shows APPROVED and still offers Apply.
		await client.apply(users.mona, 'CR-2', new Date().toISOString());

		button(fixture, '.cr-actions__apply').click();
		await settle(fixture);

		// The service is the authority, and its refusal lands in the same inline slot as any other failure.
		expect(textOf(fixture, '.cr-actions__error')).toContain('APPLIED');
		expect(textOf(fixture, '.cr-detail__header h2')).toBe('Add 1 unit of SKU-A');
	});

	it('renders a load failure with a retry that recovers', async () => {
		const fixture = await render(users.mona, 'CR-2', (client) => (client.failNext = true));

		expect(textOf(fixture, '.cr-detail__error p')).toContain('Could not reach the service');
		expect(fixture.nativeElement.querySelector('.cr-detail__header')).toBeNull();

		button(fixture, '.cr-detail__error button').click();
		await settle(fixture);

		expect(fixture.nativeElement.querySelector('.cr-detail__error')).toBeNull();
		expect(textOf(fixture, '.cr-detail__header h2')).toBe('Add 1 unit of SKU-A');
	});
});
