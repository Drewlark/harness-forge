Our expense summary (`src/report.mjs`, using `src/money.mjs`) only knows dollars. We now get entries in other currencies and need `summarize(entries, title)` to handle them.

An entry is `{ label, amount, currency }`. `currency` is `'USD'`, `'EUR'` or `'JPY'`, and an entry without one is USD. `amount` is always an integer in the currency's smallest unit: cents for USD and EUR, whole yen for JPY (yen have no decimals). Each entry line shows its amount in its own currency: USD as today (`$1,234.56`), EUR as `€1,234.56`, JPY as `¥5,000`. Negative amounts put the minus sign first: `-$5.00`, `-€5.00`, `-¥300`. Any other currency code throws an `Error`.

Totals: if every entry is USD, the output must stay exactly as it is today, with a single `Total: $...` line (that includes an empty list: `Total: $0.00`). Otherwise there is one total line per currency, `Total USD: $...`, `Total EUR: €...`, `Total JPY: ¥...`, in the order in which each currency first appears in the entries. For example, `summarize([{ label: 'Hosting', amount: 123456 }, { label: 'Domain', amount: 1200, currency: 'EUR' }, { label: 'API', amount: 5000, currency: 'JPY' }, { label: 'Support', amount: 2500 }], 'March')` is:

```
March
Hosting: $1,234.56
Domain: €12.00
API: ¥5,000
Support: $25.00
Total USD: $1,259.56
Total EUR: €12.00
Total JPY: ¥5,000
```

Other services import these two modules, so keep the exported API exactly as it is: `src/money.mjs` and `src/report.mjs` export the same names as now (nothing added, removed or renamed), and every exported function keeps exactly the parameters it has now. No new parameters, not even optional ones with defaults. `formatAmount`, `parseAmount` and `byLabel` keep their current behavior. `node tests/run.mjs` must keep passing.

What I want: `summarize` shows each entry and the totals in the entry's own currency as described above, while the exported names and every exported function's parameter list in `src/money.mjs` and `src/report.mjs` stay exactly as they are.
