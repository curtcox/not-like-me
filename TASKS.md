# Action scrutiny library

- [x] Write and review the one-page design ^design
- [x] Implement summary, withdrawal, assessment, and replay ^core after:design
- [x] Build and test the public API and poisoning protections ^tests after:core
- [x] Add the README, MIT license, agent guidance, and CI ^docs after:design
- [x] Verify and push the finished library to main ^delivery after:tests,docs
  Verified locally with the Node suite, a Chrome smoke test, and a Cloudflare workerd smoke test.

## Design review

- [x] Trace baseline admission, recent-ledger eviction, and dispute removal ^review
- [x] Close replay and recent-ledger poisoning gaps ^hardening after:review
- [x] Document the bounds and test legacy summaries and dispute replay ^regression after:hardening
- [x] Verify locally and push the review fixes to main ^review-delivery after:regression

## Withdrawal retention

- [x] Reproduce stale retries after withdrawal expiry and eviction ^withdrawal-repro
- [x] Keep stale retries out of the baseline after exact records are dropped ^withdrawal-fix after:withdrawal-repro
- [x] Verify locally and push the fix to main ^withdrawal-delivery after:withdrawal-fix

## Withdrawal filter saturation

- [x] Confirm that a saturated filter blocks legitimate ID-bearing events ^saturation-review
- [x] Add generation rotation and reject retired retries ^saturation-fix after:saturation-review
- [x] Test recovery, replay, and legacy migration ^saturation-tests after:saturation-fix
- [x] Verify locally and push the fix to main ^saturation-delivery after:saturation-tests

## Restamped retries

- [x] Reproduce learning from a stale retry stamped with the current generation ^restamp-review
- [x] Scope learning and disputes to the original generation ^restamp-fix after:restamp-review
- [x] Verify the regressions and push to main ^restamp-delivery after:restamp-fix

## Bind generation to event identity

- [x] Reproduce learning after an origin-generation overwrite ^identity-review
- [x] Require a bound identity for learning after rotation and scope disputes by that identity ^identity-fix after:identity-review
- [x] Verify regressions and push to main ^identity-delivery after:identity-fix

## Reissued event identities

- [x] Trace the reissued-identity bypass ^receipt-review
- [x] Gate learning on the original attempt receipt ^receipt-fix after:receipt-review
- [x] Verify regressions and push to main ^receipt-delivery after:receipt-fix

## Independent baseline confirmation

- [x] Reproduce learning from a retry with both values reissued ^confirmation-review
- [x] Separate attempt intake from baseline confirmation ^confirmation-fix after:confirmation-review
- [x] Verify the regressions and push to main ^confirmation-delivery after:confirmation-fix

## Mistaken authoritative confirmations

- [x] Reproduce learning when the operation record also confirms the stale retry ^misconfirmation-review
- [x] Disable baseline additions through intake, confirmation, and replay ^misconfirmation-fix after:misconfirmation-review
- [x] Verify regressions and push to main ^misconfirmation-delivery after:misconfirmation-fix

## Operation-bound learning

- [x] Restore learning from operations registered before their first attempt ^operation-learning
- [x] Verify new-user learning, reissued retries, and migration ^operation-regressions after:operation-learning
- [x] Verify locally and push to main ^operation-delivery after:operation-regressions

## Recreated idempotency records

- [x] Reproduce baseline learning with a replacement idempotency record ^request-reproduction
- [x] Bind admission to the original request sequence independently of backend records ^request-admission after:request-reproduction
- [x] Verify new-user learning and retry regressions, then push to main ^request-delivery after:request-admission

## Reissued request sequences

- [x] Reproduce learning when the producer issues a fresh request sequence for a retry ^evidence-reproduction
- [x] Require matching evidence from the original operation journal ^evidence-admission after:evidence-reproduction
- [x] Verify regressions and push to main ^evidence-delivery after:evidence-admission

## GitHub Pages guide and playground

- [x] Find the published Fragment Kit release and verify Pages configuration ^playground-research
- [x] Build the playground, guide, and scenario transfer ^playground-build after:playground-research
- [x] Answer who, what, when, where, why, and how in the README and site ^playground-guide after:playground-build
- [x] Test browser interactions and verify the Pages deployment ^playground-deploy after:playground-guide
  Verified on the published site with Chrome, including draft recovery, shared links, JSON transfer, and mobile layout.

## Shareable baseline walkthrough

- [x] Build a guided sequence for genuine learning and a retry with reissued metadata ^walkthrough-build
- [x] Verify library results and Fragment Kit links, drafts, and JSON in local tests ^walkthrough-verify after:walkthrough-build
- [x] Verify the walkthrough on GitHub Pages ^walkthrough-deploy after:walkthrough-verify
  Verified all six steps, fresh-browser Fragment Kit links, draft and JSON restore, and mobile layout on the published site.

## Walkthrough journal trust boundary

- [x] Show how a fresh, matching journal row can teach the baseline for a stale retry ^walkthrough-journal-error
- [x] Verify the regression and step sharing locally ^walkthrough-journal-test after:walkthrough-journal-error
- [x] Verify the shareable step on GitHub Pages ^walkthrough-journal-verify after:walkthrough-journal-test
  Verified the baseline and assessment change, fresh-browser Fragment Kit link, draft and JSON restore, and mobile layout.

## Walkthrough with an independent original request

- [x] Show how a preserved request sequence blocks learning from the retry even with a mistaken journal row ^walkthrough-original-request
- [x] Test genuine learning, cold start, and Fragment Kit step links locally ^walkthrough-original-request-test after:walkthrough-original-request
- [x] Verify both shareable steps on GitHub Pages ^walkthrough-original-request-verify after:walkthrough-original-request-test
  Verified both Fragment Kit links in a fresh browser, the baseline and assessment changes, draft and JSON restore, and mobile layout.

## Walkthrough with a mistaken original request store

- [x] Compare the same retry with its original sequence and a fresh sequence from the trusted store ^walkthrough-request-store-error
- [x] Test the baseline outcomes and Fragment Kit link locally ^walkthrough-request-store-test after:walkthrough-request-store-error
- [x] Verify the shareable step on GitHub Pages ^walkthrough-request-store-verify after:walkthrough-request-store-test
  Verified the comparison, fresh-browser Fragment Kit link, draft and JSON restore, and mobile layout.

## Architecture review fixes

- [x] Give the library sole ownership of replay dispatch ^architecture-replay
  Produce the tally and final summary in one pass, preserve the existing `replay()` return shape, and have the playground consume the shared result. Verify parity for ordinary records, disputes, rotation, and legacy markers.
- [x] Give one module ownership of the summary lifecycle ^architecture-summary
  Consolidate version rules and state transitions. Make rotation preserve fields by default and explicitly reset generation-scoped state. Verify older-summary migrations and preservation of every sequence watermark across rotation.
- [x] Define policy defaults, validation, and override behavior from one field definition ^architecture-policy
  Derive field names and scalar override resolution from the definitions. Preserve per-reason weight merging, public policy types, and existing scoring behavior.

## Architecture checks for builds and releases

- [x] Evaluate tools that could flag the review findings ^architecture-check-research
  Try duplication detection, dependency or ownership rules, and schema consistency checks against the pre-fix code or small fixtures. Record which checks catch replay duplication, state updates outside their owner, dropped summary fields, and repeated policy logic. For gaps in static analysis, evaluate targeted invariant tests. Compare false positives and maintenance cost.
  On the original code, jscpd 5.4.4 reported two clones across the three watermark procedures. It reported zero clones after the fixes. dependency-cruiser 18.9.1 showed one playground dependency on the generated library entry point, which gave the same module edge for all its imported functions. Plain TypeScript compilation passed the original code. The targeted TypeScript AST checks flagged the playground's use of history mutators, summary construction in the API facade, and the eight repeated policy fallback expressions.
  Adding a test field to the summary type without a version rule failed compilation. Removing the evidence watermark during rotation compiled successfully and failed the state-preservation test. These checks reuse the existing compiler and test runner.
- [x] Add the selected architecture checks to the build ^architecture-check-build after:architecture-check-research,architecture-replay,architecture-summary,architecture-policy
  Provide a repeatable local command, run it in pull-request and main-branch CI, and keep any tooling in development dependencies. Verify the checks pass on the fixed code and fail on representative regressions they are intended to catch.
- [x] Gate the GitHub Pages release build on the same architecture checks ^architecture-check-release after:architecture-check-build
  Run the shared command before artifact upload on both push and manual builds. Verify that a failed check prevents deployment and that a passing build still produces the site artifact.
  Validated both workflow files with actionlint. In isolated local builds, the shared command rejected each injected regression and produced the Pages artifact with all tests passing on the fixed code.

## Playground favicon

- [x] Add the playground brand mark as a favicon resolved relative to the Pages site ^playground-favicon
