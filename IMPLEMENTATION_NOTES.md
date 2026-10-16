# Implementation Notes

`npm ci && npm test` from a clean clone: 44 tests, 5 suites, green. `npm run lint`, `npm run typecheck`
and `npm run build` are clean too. One pre-existing exception: `src/backend/seed.ts` does not satisfy
`prettier --check` as shipped, and reformatting it would rewrite ~70 fixture lines I did not touch, so I
left it alone rather than bury my diff in it.

## 1. What I changed

**Task 1 — the two failing tests**

- `cr-state-machine.ts` — `assertTransition` only blocked moves *out of* terminal states, so everything
  else was waved through and `DRAFT → APPROVED` skipped approval entirely. It now also consults
  `canTransition`. The terminal check stays first, so leaving `APPLIED`/`REJECTED`/`CANCELLED` still
  reports the more specific `TERMINAL_STATE`.
- `cr-detail.component.ts` — `canApprove`/`canReject` looked only at the status, so a read-only viewer got
  an enabled Approve button. Fixed first with a policy check in the component, then superseded on day 3 by
  the capability block below — that progression is in the history deliberately.

**Task 2 — backend actions**

- `approve` — requires `cr_a_*`, moves `PENDING_APPROVAL → APPROVED` through the shared guard, appends to
  `cr.approvals` alongside the audit entry.
- `apply` — requires `cr_x_*`, recomputes totals from the agreement, books a positive delta against the
  agreement's budget or refuses with `INSUFFICIENT_BUDGET`, then moves to terminal `APPLIED`.
- `cr-capabilities.ts` (new) — the `cr_{action}_{scope}` reading, extracted out of `CrService`'s private
  helpers, plus `allowedActions(user, cr)` combining policy and status for callers that need to know what
  to *offer* rather than what to *enforce*.
- `seed.ts` — `buildSeed` returned fresh `Map`s filled with the module-level fixture objects, so every
  caller shared them. Invisible until `apply` started writing to budgets; then one test's spend became the
  next test's opening balance, and two `CrApiClient` instances shared a budget. It now copies anything an
  action can write to.

**Tasks 3–5 — frontend and the seam**

- `cr-view.model.ts` (new) — the UI-facing contract: `CrSummaryView`, `CrDetailView`, and
  `ApiError { code, message }`.
- `cr-api-client.ts` — maps backend entities to those views, adds the missing `apply`, and translates every
  rejection into an `ApiError`.
- `cr-detail.component.{ts,html}` — `approve`/`reject`/`apply` through the client; one action in flight at
  a time; a reason required before rejecting; failures inline with the CR still on screen.
- `cr-list.component.ts` — moved to `CrSummaryView`, so nothing under `src/frontend` imports the backend.
- `permissions.ts` — **deleted**, see §5.
- `.eslintrc.js` — `no-restricted-imports` fails the build if anything in `src/frontend` imports the
  backend. I checked it actually fires rather than trusting the config.

**Task 6 — tests**: `cr-service.spec.ts` and `cr-api-client.spec.ts` are new; `cr-detail.component.spec.ts`
grew from 2 cases to 14.

## 2. Model of the flow (UI ↔ client ↔ service)

The component holds no domain rules. `CrDetailComponent` asks `CrApiClient` for a CR and keeps the answer
in a `ViewState` (`idle | loading | loaded | empty | error`) the template renders directly. The client is
the only thing on the UI side that knows a backend exists: it defers to a timer — standing in for a network
hop, with `latencyMs`/`failNext` to make slow and failing responses reproducible — calls `CrService`, and
maps both the result and any failure into the UI's own vocabulary.

`CrService` is the authority. It resolves the CR through `CrRepo` (reads are org-scoped, so another org's
CR is indistinguishable from one that does not exist), checks the caller's policy, and routes every status
change through `transition()` → `assertTransition`, which appends the audit entry and bumps `version` on the
way through. Failures leave as `BusinessError`s carrying a code; the client turns them into `ApiError`s.

So an approve is: click → component's in-flight guard → client promise → service policy check → transition
guard → repo write → updated CR mapped to a fresh `CrDetailView` → swapped into `state.data`. The UI decides
what to *offer*; the service decides what is *allowed*, and assumes nothing upstream checked.

## 3. Invariants I keep

| Invariant | How / where |
|---|---|
| Only declared transitions happen | `assertTransition` + `LEGAL_TRANSITIONS`; `CrService.transition` is the single chokepoint every status change goes through |
| Terminal states are immutable | Same guard, terminal checked first so the error names the real reason |
| Each action needs its own policy | `cr-capabilities.ts`, read by `CrService` to enforce and by `CrApiClient` to decide what to offer |
| The UI never offers what the service refuses | Both sides read `allowedActions`; there is no second copy of the rule to drift |
| Budget is never overspent | `apply` compares a positive delta against `balance` before writing anything |
| `balance = allocated − booked − spent` | `apply` moves `booked` and `balance` by the same delta; asserted in `cr-service.spec.ts` |
| A refused action changes nothing | Every check in `apply` runs before the first mutation (see §5) |
| Every successful action is audited | `CrService.transition` appends to `cr.audit` and bumps `version` |
| Orgs are isolated | `CrRepo.scoped`; a cross-org id surfaces as `NOT_FOUND`, not `FORBIDDEN` |
| No backend type or exception reaches the UI | Mapping in `CrApiClient`, enforced by the ESLint import rule |
| The UI cannot write into the store | The client hands out copies; `CrRepo` otherwise returns live objects |

## 4. Testing strategy

Three levels, each testing what only it can:

- **`cr-service.spec.ts`** — the rules. Each action along four axes: policy, status/transition, org scope,
  budget. The negative cases assert the world is *unchanged*, not merely that something threw — a refused
  `apply` leaves both the CR and the budget exactly as they were. The budget path gets the most cases
  (refused, exact-zero, negative delta, stale stored totals, double apply) because it moves money. Error
  assertions go through a small `expectBusinessError` helper, since `toThrow` can match a message but not
  the `code` the seam later translates on.
- **`cr-api-client.spec.ts`** — the contract. What crosses the seam (and what must not), that views are
  copies, that the capability block is recomputed after every action, and that each failure class arrives
  with a usable code. One case walks every non-approver and asserts the service agrees with whatever the
  capability block claimed.
- **`cr-detail.component.spec.ts`** — rendered behaviour, never component internals: the permission ×
  status matrix, approve and apply end to end, reject's reason requirement, the in-flight state, a failed
  action that keeps the page intact, and a stale view whose refusal comes back from the service.

Both UI-side suites drive the real `CrApiClient`. Stubbing it would stop them proving anything about the
seam, which is the part worth testing here.

I sanity-checked the suite by breaking `allowedActions` to always permit approve: 7 tests failed across the
component and client specs. A test that cannot fail is not evidence.

What I skipped: `apply` reaching `INSUFFICIENT_BUDGET` *through the client* (the client owns its budgets
privately, and the backend spec covers that path), concurrency between two approvers (see §7), and the
`cr-list` page beyond the provided smoke test.

## 5. Assumptions and judgement calls

- **The seam computes action availability.** `CrDetailView.can` comes from `allowedActions`, the same
  module `CrService` checks policies with, so "allowed in the UI ⇒ allowed by the service" holds by
  construction rather than by two implementations happening to agree. The cost is a chattier payload and a
  UI that cannot answer "can I approve?" offline; the benefit is that the two halves cannot drift, which is
  the failure the planted bug was an instance of. This is why `frontend/permissions.ts` is gone — with
  `can` arriving from the seam, it was a second source of truth for the same question.
- **Approve is idempotent, apply is not.** Re-approving an `APPROVED` CR returns it unchanged, matching the
  provided `reject`/`sendForApproval`; across a seam that can fail mid-flight, a retry whose first attempt
  actually landed should not come back as an illegal transition. `apply` moves money, so a second call
  deliberately hits the terminal guard instead of quietly succeeding.
- **Budget movement is `booked`, not `spent`.** An applied CR commits money against the agreement; cash
  leaving is a separate event this slice does not model. `booked += delta`, `balance -= delta`, which keeps
  the seeded `BUD-1` arithmetic (20000 − 8000 − 2000 = 10000) consistent.
- **A negative delta releases budget** rather than being ignored. The brief only constrains the positive
  case; silently dropping a reduction would overstate commitments.
- **`apply` does not rewrite the purchase agreement.** It recomputes and stores the CR's totals and books
  the budget; amending the agreement's line items reads as the PA service's job, and the brief's wording for
  `apply` stops at totals, budget, state, audit.
- **Totals are recomputed, never trusted** — a CR carrying stale or tampered totals cannot book the wrong
  amount.
- **Order of operations in `apply` is load-bearing.** `CrRepo.findOne` returns the live stored object rather
  than a copy, so a throw partway through would leave a half-applied CR in the store. Every check runs
  before the first mutation. Making the repo hand out copies is the more robust fix; it changes provided
  code the rest of the scaffold leans on, so I documented and tested the behaviour instead of widening the
  blast radius.
- **Cross-org reads are `NOT_FOUND`, not `FORBIDDEN`** — the provided `scoped()` behaviour, kept because it
  does not leak the existence of another org's CRs.
- **Actions render disabled rather than disappearing.** One convention for both "you may never do this" and
  "not right now", so the page does not reshuffle mid-flight and a read-only user can see what exists. The
  provided spec requires Approve to stay in the DOM for a viewer, which settles it either way.
- **The UI stamps the action timestamp** (`new Date().toISOString()`), because the provided client
  signatures take `at`. A real BFF would stamp it server-side; I kept the given contract.
- **Scopes `_u` / `_w` / `_o` are treated as equivalent** — the provided service does the same, and real
  scope resolution is out of scope for this slice.

## 6. Where I used AI

Claude Code, throughout: reading the scaffold, planning the four days, drafting the implementations, tests
and these notes, and running the checks. The decisions in §5 are mine and the reasoning for each is recorded
here and in the commit messages. Two things worth naming because they shaped the result: the `buildSeed`
sharing bug surfaced as five red tests I had to diagnose rather than something I foresaw, and the first cut
of the "business failure" component test asserted on the client instead of the rendered page — I rewrote it
as the stale-view scenario it should have been.

## 7. What I'd improve with more time

- **Concurrency.** `version` is bumped but never checked. Two approvers acting on the same CR can interleave;
  `apply` should take an expected version and reject a stale write. This is the gap I would close first.
- **`CrRepo` should hand out copies**, which would make `apply`'s ordering a safety net rather than the
  thing keeping the store consistent.
- **Budget as an event log** (reserve → book → spend) instead of two numbers edited in place, so the trail
  explains itself and reversals are expressible.
- **Real scope resolution** for `cr_*_u` / `_w` / `_o`.
- **A route per CR** rather than a selected id in the shell, so the detail page survives a refresh — and
  with it, a test for the in-flight id change the component already guards against.
