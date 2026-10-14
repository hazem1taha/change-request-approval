# Implementation Notes

_Work in progress — backend is done (days 1–2), the frontend detail page and the seam are next._

## 1. What I changed

**Backend**

- `cr-state-machine.ts` — `assertTransition` only blocked moves out of terminal states, so everything else
  was waved through (`DRAFT → APPROVED` skipped approval entirely). It now also consults
  `canTransition`. The terminal check stays first so leaving `APPLIED`/`REJECTED`/`CANCELLED` still
  reports the more specific `TERMINAL_STATE`.
- `cr-service.ts` — implemented `approve` (policy, `PENDING_APPROVAL → APPROVED`, approval record +
  audit) and `apply` (policy, `APPROVED` required, totals recomputed, budget booked, terminal `APPLIED`,
  audit).
- `seed.ts` — `buildSeed` handed out the module-level fixture objects inside fresh `Map`s, so all callers
  shared them. Harmless until `apply` started writing to budgets; now each call gets its own copies.
- `cr-service.spec.ts` — new.

**Frontend**

- `cr-detail.component.ts` — `canApprove`/`canReject` looked only at the status, so a read-only viewer got
  an enabled Approve button. They now require the matching policy as well.
- `permissions.ts` — added `canRejectPolicy` and `canApplyPolicy` next to `canApprovePolicy`.

_Still to come: approve/reject through the client with loading and error states, the view model and error
translation at the seam, and the component/DOM tests._

## 2. Model of the flow (UI ↔ client ↔ service)

The component never holds domain logic. `CrDetailComponent` asks `CrApiClient` for a CR and keeps the
answer in a `ViewState` (`idle | loading | loaded | empty | error`) that the template renders directly.
`CrApiClient` is the only thing on the UI side that knows a backend exists: it defers to a timer —
standing in for a network hop, with `latencyMs`/`failNext` to make slow and failing responses
reproducible — and calls `CrService`.

`CrService` is where the rules live. It resolves the CR through `CrRepo` (reads are org-scoped, so a CR
from another org is indistinguishable from one that does not exist), checks the caller's
`cr_{action}_{scope}` policy, and routes every status change through `transition()` → `assertTransition`,
which appends the audit entry and bumps `version` on the way. Failures leave as `BusinessError`s carrying
a code; successes come back as the updated CR, which the client resolves to the component, which swaps it
into `state.data`.

So an approve is: click → component guard → client promise → service policy check → transition guard →
repo write → updated CR back up the same path into the view. The UI decides what to *offer*; the service
decides what is *allowed*, and it assumes nothing upstream checked.

## 3. Invariants I keep

| Invariant | How / where |
|---|---|
| Only declared transitions happen | `assertTransition` + `LEGAL_TRANSITIONS`; `CrService.transition` is the single chokepoint every status change goes through |
| Terminal states are immutable | Same guard, terminal check first so the error names the real reason |
| Each action needs its own policy | `isApprover` (`cr_a_*`) / `isApplier` (`cr_x_*`) in `CrService`, mirrored — not replaced — by `permissions.ts` in the UI |
| Budget is never overspent | `apply` compares a positive delta against `balance` before writing anything |
| `balance = allocated − booked − spent` | `apply` moves `booked` and `balance` by the same delta; asserted in `cr-service.spec.ts` |
| A rejected action changes nothing | Every check in `apply` runs before the first mutation (see §5) |
| Every successful action is audited | `CrService.transition` appends to `cr.audit` and bumps `version` |
| Orgs are isolated | `CrRepo.scoped`; a cross-org id surfaces as `NOT_FOUND`, not `FORBIDDEN` |

## 4. Testing strategy

Backend first, since that is where the money and the state machine are. `cr-service.spec.ts` covers each
action along four axes — policy, status/transition, org scope, and budget — and asserts the *negative*
cases leave the world untouched, not merely that they throw. The budget path gets the most cases: refused,
exact-zero, negative delta, stale stored totals, and a double apply.

Error assertions go through a small `expectBusinessError` helper, because `toThrow` can match a message
but not the `code` that the seam will later translate on.

Still to write: the permission × status matrix rendered in the DOM, an approve end-to-end through the
client, and the slow/failing response paths driven by `latencyMs`/`failNext`.

## 5. Assumptions

- **Approve is idempotent, apply is not.** Re-approving an `APPROVED` CR returns it unchanged, matching
  the provided `reject`/`sendForApproval`; across a seam that can fail mid-flight, a retry whose first
  attempt actually landed should not come back as an illegal transition. `apply` moves money, so a second
  call deliberately hits the terminal guard instead of silently succeeding.
- **Budget movement is `booked`, not `spent`.** An applied CR commits money against the agreement; cash
  leaving is a separate event this slice does not model. `booked += delta`, `balance -= delta`, which keeps
  the seeded `BUD-1` arithmetic (20000 − 8000 − 2000 = 10000) consistent.
- **A negative delta releases budget** rather than being ignored. The brief only constrains the positive
  case; silently dropping a reduction would overstate commitments.
- **`apply` does not rewrite the purchase agreement.** It recomputes and stores the CR's totals and books
  the budget, but amending the agreement's line items reads as the PA service's job, not this slice's. The
  brief's wording for `apply` stops at totals, budget, state, audit.
- **Totals are recomputed, never trusted.** `apply` recomputes from the agreement, so a CR carrying stale
  or tampered totals cannot book the wrong amount.
- **Order of operations in `apply` is load-bearing.** `CrRepo.findOne` returns the live stored object
  rather than a copy, so a throw partway through would leave a half-applied CR in the store. Every check
  runs before the first mutation. (Making the repo hand out copies would be the more robust fix; it
  changes provided code the rest of the scaffold leans on, so I documented it instead of widening the
  blast radius.)
- **Cross-org reads are `NOT_FOUND`, not `FORBIDDEN`** — the provided `scoped()` behaviour, kept because
  it does not leak the existence of another org's CRs.

## 6. Where I used AI

Claude Code, throughout: reading the scaffold and planning the four days, drafting the implementations and
tests from decisions I made, and writing these notes. Every judgement call in §5 is mine; the reasoning
for each is recorded above and in the commit messages rather than left implicit.

## 7. What I'd improve with more time

- Make `CrRepo` hand out copies and take a version for optimistic concurrency, so two approvers racing on
  the same CR cannot interleave, and `version` means something.
- Model the budget movement as an event (reserve → book → spend) instead of two numbers edited in place.
- `cr_*_u` / `cr_*_w` scopes are treated as equivalent to `_o`; real scope resolution (own / workspace /
  org) is the obvious next rule.
