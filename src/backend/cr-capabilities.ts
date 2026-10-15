import { CrStatus } from './cr.enums';
import { canTransition } from './cr-state-machine';
import { ChangeRequest, ReqUser } from './cr.types';

/**
 * Which actions a user may take on a CR right now — policy AND status, in one place.
 *
 * `CrService` enforces the two halves separately so it can report the right error code (FORBIDDEN for a
 * missing policy, ILLEGAL_TRANSITION/TERMINAL_STATE for the status). `CrApiClient` asks `allowedActions`
 * what to offer the UI. Both read from here, so the buttons the UI renders and the rules the service
 * enforces cannot drift apart.
 */

export interface AllowedActions {
	approve: boolean;
	reject: boolean;
	apply: boolean;
}

function hasAny(user: ReqUser, policies: string[]): boolean {
	return !!user && policies.some((p) => user.policies.includes(p));
}

export function hasUpdatePolicy(user: ReqUser): boolean {
	return hasAny(user, ['cr_u_u', 'cr_u_w', 'cr_u_o']);
}

export function hasApprovePolicy(user: ReqUser): boolean {
	return hasAny(user, ['cr_a_u', 'cr_a_w', 'cr_a_o']);
}

export function hasApplyPolicy(user: ReqUser): boolean {
	return hasAny(user, ['cr_x_u', 'cr_x_w', 'cr_x_o']);
}

export function allowedActions(user: ReqUser, cr: Pick<ChangeRequest, 'status'>): AllowedActions {
	return {
		approve: hasApprovePolicy(user) && canTransition(cr.status, CrStatus.APPROVED),
		// Rejecting is an approver's call — see CrService.reject.
		reject: hasApprovePolicy(user) && canTransition(cr.status, CrStatus.REJECTED),
		apply: hasApplyPolicy(user) && canTransition(cr.status, CrStatus.APPLIED),
	};
}
