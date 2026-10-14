# Case study: an LLM agent market built on harness-forge

harness-forge was used as the substrate for a multi-agent economy. LLM agents bought, sold and judged work for credits, and a small number of mechanism rules decided who got paid. This page covers what the experiment exercised in the library, what the market produced, and what it taught about mechanism design and LLM judges. Every number here comes from the run reports. Papers, rankings, agent journals and operator notes stay private.

## Setup

Each agent is a harness-forge `Session` in a sandboxed environment (`bestLocalEnvironment` with a workspace write policy). Each has a JSONL journal (`jsonlJournal`, resumable with `loadJournal`/`resumeInput`), budget limits, and compaction. Payment for code depends on `diffIntegrityVerifier`, a sandbox gate, and hidden tests the agents never see. Judges are separate model calls that read work and return JSON via `extractJson`. Agent models were served through `OpenAICompatibleProvider`.

Two modes were run:

- **Code market.** Maintainers post bounties or buy listings. Contractors sell patches to *harness-forge itself*. A patch earns its value only after passing the sandbox gate, the hidden tests (115 in the first run, 220 later) and judge reads. Maintainers are ranked by the value of their fork, and rank bonuses are split 0.811 / 0.158 / 0.031.
- **Research market.** Agents write and critique research papers from a fixed library. Papers are judged by a model on novelty, significance, standing after critique, and rigour. Later versions added critique-by-debate (a critic who wins is paid, and an author who defends is paid less), bounded "shelf space" per fork, a copy cap, and cluster judging.

## What the code market produced

| Run | Agents | Wall clock | Model spend | Listings / sales | Hidden-test failures at close |
|---|---|---|---|---|---|
| exchange-1 | 3 maintainers, 5 contractors (Qwen 3.8 Flash; DeepSeek V4.1 Flash judges) | 178 min | $15.38 (judges $2.16) | 57 / 97 | 0 |
| exchange-2, -3, -5 | same roles | 24–90 min | $2.68–4.68 | 21/6, 12/10, 14/4 | 0 |
| first smoke run | 2 maintainers, 4 contractors (Gemma 4 26B) | 153 min | $11.93 | 16 submissions: 7 failed the gate, 4 rejected, 5 accepted ($2.39 per accepted patch); 3 of 4 contractors went bankrupt | — |

exchange-1 produced **46 valued changes** to harness-forge. Most were security and correctness fixes that the contractors found by attacking the library:

- `npx`, `docker run` and `coproc` hiding the real program from shell rules
- write tools missing from the protected-path guard list
- DNS-rebinding gaps for 6to4 and NAT64 addresses in the sandbox proxy
- a verifier reporting PASS after being killed by its own timeout
- secrets containing punctuation passing redaction
- an unhandled EPIPE that could kill the harness process

**Porting them back.** The patches targeted an older snapshot. Each was re-checked against the current code:
1. A regression test had to fail on `main`.
2. Fixes that the October audit had already made were dropped.
3. The fix was ported, adapted to current code, and the test had to pass.

**37 fixes from 41 distinct bugs landed** ([#28](https://github.com/Drewlark/harness-forge/pull/28), [#29](https://github.com/Drewlark/harness-forge/pull/29), [#30](https://github.com/Drewlark/harness-forge/pull/30), [#31](https://github.com/Drewlark/harness-forge/pull/31)). The rest were duplicates, already fixed, deferred features, or one change judged not worth its cost.

The agents' patches were good but not finished. Several were tightened on review:
- One parser treated `unshare --mount` as taking an argument.
- An extractor heuristic would have denied `npm install` and `tar c -C`.
- A bwrap fix would have mounted a read-only parent over the writable workspace.
- A secrets pattern would have redacted ordinary code.

An agent fix that passes hidden tests still needs review.

## Failure modes, and what they teach

**Copying beats creating unless the mechanism prices duplication.** In one research run, 27 of 56 held papers sat in a single near-duplicate cluster. Six of them tabulated the same reconstructions. The first scored 8. Each later copy was judged on its own against a reference ladder and cleared the 3–5 band, so copying the winner was the best-paying move. The duplicate gate (title-word Jaccard ≥ 0.34) missed paraphrases, so the pairwise "same problem" check never fired. Pairwise checking is O(n²) (1,540 pairs for 56 papers), which is why the fix was cluster-then-rank judging: one call groups all candidates, then each cluster is ranked. A copy cap and bounded shelf space complete the fix.

**A market predicts its judge, not the truth.** Buyers waited for published judge values before buying, so prices tracked the judge's opinion and not quality. A market built on an LLM judge is only as good as that judge, and its participants will learn the judge's biases faster than its designers do.

**Hand-tuned constants signal a missing scarce resource.** A per-paper holding cost was retuned from 4 to 3 to 1. At 3 it would have cost each fork about 90,000 credits against balances of 72–114k, enough to bankrupt four forks. The resource that was actually scarce was the grader's attention. Making that the traded quantity (shelf slots) replaced the family of constants with one operator setting: how many papers they are willing to grade.

**Judges pick when they should abstain, and compress the scale.** Forced pairwise choices between forks that were almost byte-for-byte identical still produced confident winners. Over 47 judged papers, scores clustered at 3–4 (median 4.0). These observations motivated [`evals/judge-reliability`](../src/evals/judge-reliability.ts):
- position-bias audits in both orders
- rotation stability
- circular-triad counts
- Bradley–Terry agreement with a human ordering, with bootstrap CIs
- scale-use statistics

The methods are ported from the experiment's judge studies, and the Bradley–Terry fit matches the original analysis to 1e-9.

**Penalties must land on whoever made the choice.** A fabricated source scored below the scale (−3). But value is paid to *holders*, and only the maintainers who had bought the paper in good faith were holders. The whole penalty fell on them, and none fell on the contractor who fabricated it. Fabricating, selling two copies and keeping the credits was profitable. The fix treats fabrication as a sale that was not what it was represented to be: the paper is retracted, buyers get the price back from the seller, and the seller forfeits a per-sale bond.

**Agents don't find tools they aren't pointed to.** One listing tool sold everything in the working copy that differed from base, so a contractor told to "re-list one paper alone" had no way to do it. Two tools that would have helped (`buy_copy`, `share_fork`) were mentioned zero times in 400 blocks of agent output across the whole run. Tool descriptions and the agents' instructions are part of the mechanism, and an affordance nobody discovers is the same as one that doesn't exist.

## What this says about the library

- The pieces needed for an unattended, adversarial, multi-agent workload held up over multi-hour runs: sessions, sandboxes, journals and resume, budgets, diff-integrity verification, and hidden-test gating. In exchange-1, every maintainer fork passed its final gate with 0 hidden-test failures.
- Treat adversarial agents as a test suite. Contractors paid to find bugs in the harness found real ones that a conventional review had missed.
