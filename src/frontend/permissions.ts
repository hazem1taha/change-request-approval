import { ReqUser } from '../backend/cr.types';

/**
 * UI-side reading of the `cr_{action}_{scope}` policy strings. These mirror the checks CrService makes
 * (`isApprover` / `isApplier`); the service stays the authority — the UI only uses them to decide what
 * to offer, never to decide what is allowed.
 */

export function hasPolicy(user: ReqUser, policy: string): boolean {
	return !!user && user.policies.includes(policy);
}

function hasAnyPolicy(user: ReqUser, policies: string[]): boolean {
	return policies.some((p) => hasPolicy(user, p));
}

export function canApprovePolicy(user: ReqUser): boolean {
	return hasAnyPolicy(user, ['cr_a_u', 'cr_a_w', 'cr_a_o']);
}

/** Rejecting is an approver's call in the service (`CrService.reject` requires `isApprover`). */
export function canRejectPolicy(user: ReqUser): boolean {
	return canApprovePolicy(user);
}

export function canApplyPolicy(user: ReqUser): boolean {
	return hasAnyPolicy(user, ['cr_x_u', 'cr_x_w', 'cr_x_o']);
}
