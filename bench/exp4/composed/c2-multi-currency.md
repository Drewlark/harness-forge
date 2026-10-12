# c2-multi-currency: rationale

**Shape:** autonomous-coding, single writer, using `autonomy/goal` with a completion audit. The user's main concern is the frozen public API, so most of the verification targets that. The project tests cannot see it.

Each run extracts the first commit to a temp directory and compares the current modules against it:
- `api-unchanged`: same export names, and identical parameter-list text for every exported function. No added or defaulted params, and no `arguments` smuggling.
- `compat`: formatAmount, parseAmount and byLabel give identical results and throws on ~38 inputs, including extra-arg calls. summarize gives byte-identical output for all-USD input, including `[]`.
- `currency-spec`: the brief's worked example verbatim, plus negatives (`-€5.00`, `-¥300`), JPY and EUR thousands separators, single-currency totals, first-appearance total order, and unknown codes (`GBP`, `eur`) throwing an Error.

Also gated on `node tests/run.mjs` and diff-integrity. tests/** is protected.

These gates were checked on a mock repo: they fail on the original code and on API cheats (defaulted param, extra export), and pass on a correct solution.

**Prompting:** the prompt states the four hard constraints and says to keep helpers module-private. Also included: auto-continue, stuck-detector, `mask` context, and git commit/reset/stash denied.
