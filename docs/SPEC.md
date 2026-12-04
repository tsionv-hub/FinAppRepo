# Finance Planner – Standalone Mobile App Spec (merged, current)

Single source of truth. `reference/prototype.html` is the working prototype: where this spec is silent, the prototype's behaviour is intended. The prototype reads the sheet through a Claude connector; the app replaces that with direct Google Sheets API calls. Port the calculation logic as pure, unit-tested functions.

## 1. Principles and targets
- **Phone only, iPhone and Android.** One codebase as a PWA (installable from the browser, app shell works offline). Optional later: wrap with Capacitor for the stores. No native code to start.
- **Fully local, no backend, no analytics, no telemetry.** Financial data only travels between the phone and the user's own Google Sheet.
- **The Google Sheet is the source of truth.** The app reads it and writes only on explicit save buttons.
- **Standalone:** no sheet ID, credentials, names or personal data in the source, fixtures or template.
- **Bilingual UI** (English and Hebrew, right-to-left). **Sheet data is English only.**
- Mobile first, max content width about 640 px, light and dark theme.

## 2. First run
1. Welcome screen asks for the Google Sheet link (full URL or bare ID; the ID follows `/d/`).
2. Google sign-in (read and write). If the user has not configured sign-in, show a guided setup with the exact steps and a field for their OAuth client ID.
3. Validate the sheet: show a checklist of tabs and columns found or missing with actionable messages. Offer **Download sheet template** (section 3.6).
4. Stored locally: sheet ID, OAuth client ID, language, UI choices. Never stored: access token (memory only), any financial data.
5. Settings: **Change sheet**, **Forget this sheet** (wipes everything stored).

## 3. Sheet schema
Rows in Settings are found by key; columns in other tabs by header name (column order is free). Numbers may contain commas. Use unformatted values.

### 3.1 Settings (A key, B value, C notes)
base_currency (ILS), display_currency (ILS/USD/EUR; bottom-line only), inflation_enabled (0/1), inflation_rate_pct, start_date (app uses the current month), FX rows USD and EUR (rate to ILS, live via GOOGLEFINANCE in the sheet), monthly_saving_ILS, yearly_free_cash_ILS, yearly_intel_grant_USD (a value, not shares), capital_gains_tax_pct (25), income_tax_pct (50), intel_vest_years (4), intel_vest_every_months (6), birth_year, retirement_age, pre_retirement_allowance_ILS (monthly), pension_start_age (67), pension_deposit_growth_pct, pension_exempt_pct, pension_exempt_ceiling_ILS, pension_tax_credit_points (2.25), old_age_allowance_ILS, return_factor_optimistic (1), return_factor_moderate (0.75), return_factor_pessimistic, history_interval_days (days between History lines, default 7; 0 = off) (0.5).

### 3.2 Holdings
id, name, vendor, account_number, owner, type, investment_style, investment_track, currency, current_amount, deposited_amount, return_5y_avg_pct, deposit_fee_pct, management_fee_pct, tax_type, include_in_total, ticker, quantity, available_from, opened_date, last_updated, notes; then computed convenience columns (the app ignores them and computes itself).
- `type`: Study fund, Investment fund, Savings plan, Brokerage, Cash, Stocks, Stocks (unvested). Pension is not in this tab.
- `tax_type`: none, capital_gain, income (blank = none). `include_in_total`: 1/0 (blank = 1).
- Value ILS = current_amount × FX of currency. Deposited ILS = deposited_amount × FX; blank = value (gain 0).
- **The return used** is the official 5-year average when the holding has a fund number with one (12.12), else `return_5y_avg_pct` (an estimate); together this is the **best 5-year return** (v1.39); a blank cell means "no figure of my own" and uses 6% for funds (0% for cash and stocks), flagged "no official return data" (v1.35). In both cases it is before the personal management fee, so the projection uses return × scenario factor − `management_fee_pct` (12.17).
- Stock rows: current_amount is a sheet formula quantity × GOOGLEFINANCE(ticker,"price"); the app only reads numbers and never calls a market API.
- Never display or log full account numbers; the app does not need them.

### 3.3 Pension (one row per fund)
id, name, owner, current_amount_ILS, monthly_deposit_ILS, deposit_fee_pct, accumulation_fee_pct, yearly_return_pct, conversion_coefficient, stops_at_early_retirement (blank = 1), notes.

### 3.4 Goals
id, name, target_amount_ILS, target_year, target_month (blank = 1), priority, notes, spend_when_due (blank = 1), type.
- type blank = normal goal; `reserve` = rainy day fund (amount only); `retirement` = early retirement (amount and date derived from Settings; the app recomputes them).

### 3.5 Write rules
Only on explicit save, only in English UI (reject goal names with Hebrew letters): append new goals (id, name, amount, year, month, priority, "Added in app", spend flag); update the rainy day fund amount; update retirement_age and pre_retirement_allowance_ILS. Nothing is written automatically. ToDo tab is not read by the app.

### 3.6 Template
Downloadable template (CSV set or .xlsx) with Settings, Holdings, Pension, Goals, ToDo, the headers above, one generic example row per type, the GOOGLEFINANCE formulas and a note per tab.

## 4. Loading
One batch request for all tabs. Status line "Updated <time> · USD <rate>"; Reload button. Goals added but not saved stay in the list across reloads marked "(not saved)". Handle: not signed in, no access, sheet or tab missing, rate limit, offline: each with a plain message and retry.

## 5. Calculation model (pure functions)

### 5.1 Values and tax
Per holding: value, deposited, gain in ILS. Tax: capital_gain = max(0, value − deposited) × capital gains rate (no credit for losses); income = value × income tax rate; none = 0. Post-tax = value − tax. Totals cover included holdings only; **pension is never in totals**. A toggle decides whether unvested Intel counts in totals; it never makes it liquid.

### 5.2 Time grid and order
Monthly steps, k = 0 now. Each month: growth, then Intel sale and vesting, monthly saving, January contributions, retirement withdrawal, goal checks, record totals. Horizon = latest of 2036, last goal year, retirement end year. Monthly growth = (1 + r × scenario factor)^(1/12) − 1 with r = return_5y_avg_pct.

### 5.3 Return scenario
Dropdown in the Projection panel: Optimistic (factor 1), Moderate (0.75, default), Pessimistic (0.5), factors from Settings. Multiplies every holding's return including Stock reinvestment. Not saved to the sheet. Pension funds use their own Pension-tab return (open question whether the factor applies).

### 5.4 Savings
Monthly saving: spread over included, non-unvested holdings in proportion to value, raising deposited. Yearly free cash: each January, over capital_gain holdings in proportion to value. Yearly Intel grant: each January, USD converted at the live rate, added as a new unvested lot. From January of the retirement year yearly free cash and the grant stop; monthly saving continues (decision pending).

### 5.5 Intel vesting, sale and reinvestment
Unvested shares are lots; a lot vests in intel_vest_years × 12 / intel_vest_every_months equal tranches (default 8), the first one interval after creation. Unvested value is never liquid. **Vested Intel is sold:** existing vested shares in the first month, each tranche the month it vests. Income tax at the marginal rate is taken at the sale. Net proceeds go into the synthetic holding **Stock reinvestment**: liquid, capital_gain tax on growth, basis = net proceeds, return = value-weighted average return_5y of Study fund, Investment fund, Savings plan and Brokerage holdings (not cash, Intel, pension). Shown in the Holdings list when non-zero. The stock tax and selling model is a known simplification (ToDo T1).

### 5.6 Goals
Due on the 1st of its month (default January). Paid from liquid money only: included holdings except unvested Intel and pension. Available = liquid post-tax − rainy day fund; funded if available ≥ amount. If spend_when_due = 1 a single fraction of every liquid holding is sold so net proceeds equal the amount and deposited shrinks by the same fraction.

### 5.7 Rainy day fund
Counted in totals, never spendable: subtracted before any goal check and before free money. Covered if liquid post-tax ≥ amount.

### 5.8 Early retirement
Starts January of birth_year + retirement_age (at earliest next year) until December of birth_year + pension_start_age − 1. The monthly allowance is withdrawn from liquid post-tax money, proportionally, never touching the rainy day fund. If available money is below the allowance in a month the goal is short; shortfall = sum of missing amounts. Displayed amount = allowance × 12 × years until pension.

### 5.9 Inflation
When enabled, goal amounts, allowance and rainy day fund are in today's money and inflated by (1 + rate)^(k/12) at each check; displayed projections are divided by the same factor.

### 5.10 Pension panel
Separate from totals, goals and free money. Per fund: monthly deposit (growing by pension_deposit_growth_pct) net of deposit fee; yearly accumulation fee on the balance applied monthly; interest at the fund's return; deposits stop in January of the retirement year when stops_at_early_retirement = 1; interest continues until pension_start_age. Monthly pension = balance ÷ conversion_coefficient. Tax: exempt share pension_exempt_pct up to pension_exempt_ceiling_ILS per month **per owner**, remainder taxed with the income tax brackets less pension_tax_credit_points (12.17). Show total at pension age, monthly pension pre-tax and after tax, and the share of the retirement allowance covered (plus optional old-age allowance). Inflation toggle shows today's money.

### 5.11 Free money
Largest post-tax amount X removable from liquid holdings now such that every remaining goal and the retirement withdrawals stay funded and the rainy day fund stays intact. Upper bound = liquid post-tax − rainy day fund. Bisection (24 iterations now, 14 for the curve), removing X proportionally and re-simulating the future. Future saving and growth count, so a future shortfall that they close does not reduce today's free money. If 0 because goals cannot be met, show the extra monthly saving needed (bisection up to ₪1M); if one goal limits it, name it. Free money curve: monthly snapshots, evaluated every 3 months (every 6 when horizon beyond 2040); after the last goal and full vesting it follows the post-tax curve at a roughly constant distance.

### 5.12 Colored money
Today's liquid post-tax money L split into four lines: Rainy day fund (grey) = min(fund, L); Early retirement (purple); Other goals (orange, with count) = goals sorted by due date, R(k) = L − maxFree(first k goals), each gets R(k) − R(k−1); Free (green) = maxFree(all). A goal covered by future saving shows ₪0 "covered by future saving".

## 6. UI
Order and defaults (all panels collapsible; only Free money and Projection start open):
1. **Totals:** post-tax large, pre-tax smaller below, one panel; amounts visible in the collapsed header; estimated tax and pension line inside.
2. **Free money:** amount, explanation, colored bar, legend.
3. **Projection:** scenario dropdown, date slider (month steps, status for the chosen month: pre-tax, post-tax, free money), chart (SVG) with pre-tax, post-tax and free money lines; goal markers as a small dot on the post-tax line plus a tick (green funded, red short; no dashed lines); shaded retirement band labelled with retirement age and pension age; marker for the selected date.
4. **Next goals** (three nearest, with date, time remaining, amount, status). **Goals** (collapsible list with rainy day row, rows with amount, month and year, on track or short, projected balance, spend checkbox, progress bar; early retirement row shows age; add-goal form with name, amount, year, optional month, spend checkbox; "Save N new goals to sheet" button). **Pension** panel with a collapsed assumptions section. **Assumptions** (rainy day fund with Save, retirement age and allowance with Save, savings, Intel grant USD, inflation, tax rates, toggles). **Holdings** list at the selected date (vendor, owner, 5-year average, pre-tax and post-tax; pension pre-tax only). **Breakdown by type**.
5. Every field starts from the sheet; edits are what-if until the matching save button.
6. **Hebrew:** all labels translated, RTL, goal names via a built-in dictionary (first names, wedding, car, apartment, etc., rainy day fund, early retirement; unknown words stay), adding and saving disabled with a note, ILS amounts wrapped in LTR isolates.
7. Quality: full recalculation under about half a second on a phone; slider must not rerun the full simulation (cache until an input changes); Web Worker if needed.

## 7. Architecture
- TypeScript, Vite, static build to `dist/`. Light UI layer (vanilla or Preact); hand-built SVG chart. Modules: model (pure), sheets, auth, i18n, state, ui, storage.
- **Google access: sign in with Google in the browser** (Google Identity Services token flow, no server). Scope `https://www.googleapis.com/auth/spreadsheets`. Calls straight to `sheets.googleapis.com`: values:batchGet, values:append, values:update. Token in memory only; silent re-request on expiry; clear "Sign in again" screen.
- The user creates their own OAuth client (Web application) in their own Google Cloud project, enables the Sheets API, adds the app's origin as an authorized JavaScript origin; consent screen may stay in testing mode with the user as test user.
- **Hosting:** any static HTTPS host (GitHub Pages, Cloudflare Pages, Netlify); the files contain nothing personal so the host can be public. PWA manifest, icons, service worker caching the app shell only; financial data never cached to disk. Development on localhost.
- **Test first:** Google sign-in pop-up from a home-screen install on iPhone (and Android). Fallback: open the same URL in the browser.
- CSP: connect only to sheets.googleapis.com and accounts.google.com; only external script is Google's sign-in library.

## 8. Privacy and security
No analytics, error reporting or value logging. No data leaves the device except calls to Google for the user's own sheet. Token in memory only; "Forget this sheet" wipes local storage. No secrets or personal data in the repository.

## 9. Out of scope for now
Pension modelling beyond section 5.10; dynamic withdrawals beyond the fixed allowance; non-ILS goals; multiple sheets or users; share-vesting calendars; non-ILS display except bottom-line totals; use of fee columns in projections.

## 10. Tests and acceptance
- Unit tests per rule in section 5 using a small fictional fixture (no real data); post-tax total matches a hand calculation.
- A new Holdings row typed in the sheet appears after Reload; changing income_tax_pct changes only income-taxed rows; study funds never show tax; pension never in totals.
- Goals small relative to saving: free money = liquid post-tax − rainy day fund. Raising a goal never increases free money; adding saving never decreases it.
- After the last goal and full vesting: free money = post-tax − rainy day fund − unvested post-tax.
- Goal due dates fall on the 1st of the chosen month; default January.
- Intel: vested shares sold in month 1; each tranche sold at vesting; proceeds appear in Stock reinvestment with income tax taken.
- Scenario: Pessimistic ≤ Moderate ≤ Optimistic total at any future date.
- Retirement: yearly saving and grant stop; too-high allowance shows Short with a total.
- Pension: per-owner exemption ceiling; deposits stop at retirement.
- Hebrew: RTL, no writes possible, goal names translated.
- Sign-in failure, missing tab, offline each show a clear message.

## 11. Decisions still pending (defaults apply until decided)
1. Monthly saving after retirement (default: continues).
2. Unvested Intel at retirement (default: keeps vesting).
3. Whether fees reduce returns (reported 5-year returns are usually net of fees).
4. Whether the scenario factor applies to pension (default: no).
5. Stock tax and selling model (ToDo T1, default as in 5.5).
6. Option to start pension at age 60 (default: pension starts at 67).

## 12. Additions after v1

### 12.1 Recurring goals
Goals tab, two optional columns: `repeat_every_years` (blank = once) and `repeat_until_year` (blank = until the end of the projection). The amount is per occurrence, in today's money. Each occurrence is due on the 1st of `target_month` and is checked like a normal goal (funded, spend, free money). The list shows one row per recurring goal ("N of M funded"); the chart marks every occurrence; the popup lists them. The add-goal form has "Repeat every … years" and "Until year".

### 12.2 Loans (optional Loans tab)
Columns: id, name, owner, kind (`installments` or `lump_sum`), balance_ILS (owed today), interest_rate_pct (blank = 0), monthly_payment_ILS (installments), repay_year and repay_month (lump sum; month blank = January), notes.
- Interest is added monthly. Installments are paid each month until the balance is 0; a lump sum is paid in full on the 1st of its month.
- Repayments come from liquid post-tax money, never from the rainy day fund. A missed installment stays owed and is added to the next payment; "short" is the most the user falls behind.
- Repayments are checked like goals: they count for free money (with a "Loan repayments" line in the colored bar) and appear in Next goals and on the chart.
- A loan is an "anti-holding" with its own **Loans** panel (after Goals, only when there are loans): each loan's balance at the selected date as a negative amount, its plan (monthly payment and payoff date, or repayment date) and status; the header shows the total owed. Headline totals are not reduced; an "After debts" line shows post-tax minus the amount owed today.

### 12.3 Languages
Every screen, popup and message is available in English and Hebrew (the build fails if a Hebrew string is missing). Adding and saving work in both languages; text the user types (such as goal names) is saved as typed. Tab and column names stay English.

### 12.4 Model fix
When every eligible account is empty, monthly saving and yearly cash are split evenly across those accounts instead of being lost (the prototype dropped them from then on).

### 12.5 Early retirement panel and layout (v1.5)
- `retirement_age` blank = **60**. Early retirement has its own panel: start (January of birth_year + age), last year, pension start, years, monthly allowance, total, status, money set aside today, share covered by the pension, and the age/allowance fields with their Save button (moved from Assumptions).
- Every panel has a 🤔 button with a short explanation (it never opens or closes the panel). Panels are grouped as Today / Your plans / Details & settings, with a sticky jump bar; closed panels show a key value in their header (status badge, total, next date).

### 12.6 Sections (v1.8)
Quick look (current status, projection) · Your money & goals (holdings with money by type on top, goals, loans) · Retirement & pension (early retirement, pension) · Settings (assumptions). The Next goals panel was removed. Every panel starts closed (v1.29; before that the projection started open).

### 12.7 Ask AI (v1.9, optional, opt-in)
A floating 💬 Ask AI button opens a chat with Google Gemini, using each user's own free Gemini API key (stored on the phone only; Remove AI key and Forget this sheet delete it). First use: a red privacy warning that must be accepted (question and sheet numbers go to Google; free-tier data may be used to improve Google's AI; the developer sees nothing; account numbers are never sent), then step-by-step key setup with a test call (any key format is accepted; Google's answer decides; the setup screen reopens when the user returns from AI Studio). Later: a short 🥱🧑‍⚖️ reminder once per app opening, with "Don't show again" from the 4th time. Each question sends the sheet data, the app's own results and the user guide; the conversation lives in memory only while the chat is open and nothing is stored. This is the one exception to section 1's "data only travels between the phone and the sheet", made at the user's explicit choice.

- v1.10: a "🔒 Don't send my data" checkbox in the chat sends only the question and the user guide (no sheet data or results); switching it starts a new conversation; the choice is remembered on the phone; the privacy warning and reminder mention it.

### 12.8 Updates and header (v1.11)
On start and when returning to the app (online), it compares its version with the site's `version.json` and reloads once if newer; the service worker always revalidates the page (GitHub Pages lets browsers reuse pages for 10 minutes). The version is shown in brackets next to the title. The quick-navigation bar was removed.

### 12.9 Beta channel (v1.12)
A `beta` branch is built with `VITE_CHANNEL=beta` and published under `/beta/` as a separate app ("Finance β", BETA-ribbon icon, version shown as `-beta`). It has its own storage prefix (`fpb_`), service worker scope and cache; the stable service worker ignores `/beta/`. Changes land on `beta` first and are released by merging `beta` into `main`.

### 12.10 Deposits (v1.13)
Optional `Deposits` tab, one row per deposit: `holding_id` (Holdings `id`), `date`, `amount` (holding's currency) required; `deposit_id`, `currency`, `notes` optional; other columns (e.g. a `holding_name` formula) are kept. Dates may be ISO, day-first d/m/y or d.m.y, or a sheet serial. The holding popup lists the holding's deposits, the total, first and last date, and the return so far: the yearly rate r that solves Σ amount·(1+r)^(years since deposit) = current_amount (shown only with a span of two months or more). An add form appends a row in the tab's own column order (`deposit_id` = next `D<n>`) and, if ticked (default), adds the amount to the holding's `current_amount`. `deposited_amount` is read as typed first: a formula (e.g. SUMIFS over Deposits) is left alone, a number gets the deposit added, and a blank becomes the value before the deposit plus the deposit (v1.14.1). The projection still uses `deposited_amount` as the cost basis. Deposits go to Ask AI with the sheet data (holding name, date, amount; no row numbers).

### 12.11 Holding groups, bank balance, share grants (v1.14)
Holdings gets two optional columns. `group` is one of `study_fund`, `fund`, `trading`, `bank` or `stocks`; when it is blank or unknown, the group comes from `type`: Study fund → study_fund, Cash → bank, Stocks and Stocks (unvested) → stocks, Brokerage → trading, anything else → fund. `fund_number` is free text.

The Holdings panel shows one sub-section per group in that order, then Pension, each with a count and a pre-tax subtotal at the selected month.

The holding popup by group:
- **study_fund:** details only; the fund number is shown.
- **fund and trading:** deposits (12.10); the fund number is shown for funds.
- **bank:** a balance form that writes `current_amount`, in the row's own currency.
- **stocks:** share grants. A grant goes to the `Stocks (unvested)` holding with the same ticker, or else to the holding tapped. Saving appends a row to the optional Grants tab (`holding_id`, `date` and `shares` required; `grant_id` = next `GR<n>`; `notes`) and adds the shares to that holding's `quantity`. Its value is usually `quantity × GOOGLEFINANCE`.

The projection is unchanged: vesting still uses the Settings vesting values. Groups, fund numbers and grants go to Ask AI.

### 12.12 Official fund data (v1.15)
For study_fund and fund holdings with a `fund_number`, the app reads the latest month for each number from data.gov.il, which sends CORS `*`. It queries `datastore_search` on the "2024–today" resources: Bituach-Net (`c6c62cc7-…`) for type `Savings plan`, Gemel-Net (`a30dcbea-…`) for everything else. There is one request per database, filtering on `FUND_ID` (list) and sorting by `REPORT_PERIOD` descending. Fund IDs repeat across the two databases, so the database comes from the holding type. A policy can invest through another company's provident fund: a policy track not found in Bituach-Net is looked up in Gemel-Net in the same Gemel-Net request (v1.15.1).

`fund_number` may hold several numbers. The holding is then split evenly between the tracks: return = mean over tracks of (official `AVG_ANNUAL_YIELD_TRAILING_5YRS`, else `AVG_ANNUAL_YIELD_TRAILING_3YRS`, else the sheet's `return_5y_avg_pct`, else 6% when that cell is blank). That return replaces `ret` for the projection, and the Stock reinvestment average is recomputed from it. Fees are never taken from official data; the sheet's fees are kept, because personal fees are usually lower.

The popup shows per track: name, 5-year and 3-year yearly averages, year to date (with month), the fund's average fee next to the user's, and stock and abroad exposure as a percent of assets. The panel marks such returns "(official)".

Results stay in memory for the visit only and are never stored. If the fetch fails, the sheet's returns are used. Demo mode does not fetch. Since v1.17.1 it uses made-up official figures built into `src/example.ts` instead, for made-up fund numbers 99901–99905. Those numbers are above any real fund ID, so a downloaded example sheet never matches a real fund. Demo mode labels these figures as made up. Only fund numbers are sent. The data goes to Ask AI with the holdings. The CSP `connect-src` adds `https://data.gov.il`.

### 12.13 Collapsible groups, official returns chart (v1.16)
Each Holdings group (including Pension) is a collapsible section. Sections start closed every time the app opens (v1.29: no longer remembered; an older `hold_open` value is removed); while the app runs, a section stays as the user left it.

At the bottom of the Holdings panel, an "Official returns" chart compares every holding with official data in one vertical column chart. A selector picks the period: 5 years or 3 years (yearly averages), or since January. The choice is remembered on the phone (`ofc_period`). A holding split between tracks shows the plain average of its tracks. Columns are sorted best first, in reading order (right to left in Hebrew). Each column shows its value; negative values go below the zero line, and a missing value shows "–". Names are rotated and shortened to 18 characters. The note names the latest month of the data. (v1.16.1)

**v1.17:** Columns are coloured by holding type (study fund, investment fund, savings plan, brokerage, other), with a legend.

Each column is labelled with a short name:
- the optional Holdings `short_name`, if filled;
- otherwise the holding name itself. (v1.24: the label used to be built from a vendor short form plus the last digits; now name your holdings short, e.g. `GL.ABC...1234`.)

Tapping a column picks it:
- the other columns dim;
- a line under the chart names the holding, with a "Show in list" button that scrolls to it;
- its row in the list is highlighted, and its group opens.

Tapping the column again clears the pick. Redraws take the groups' open state from the screen, so a fast redraw doesn't undo a close.

### 12.14 Several sheets on one phone (v1.18)
The phone keeps a list of sheets in `sheets`: `[{id, nick}]`, holding only the sheet ID taken from the link and the user's nickname. It is meant for one person per phone. Access is still Google's: the signed-in account must be able to open the sheet.
- **Adding a sheet:** a new link needs a nickname, up to 40 characters.
- **Main screen:** the open sheet's nickname is shown at the top as a dropdown. It switches sheets, renames the current one (`prompt`) or adds one (setup screen). Reload sits at the end of that line (v1.25); when the dropdown is not shown (example mode), Reload stays on the "Updated" line.
- **Setup screen:** lists the saved sheets to open.
- **Sheet check:** shown once per sheet. `checked` is a list of sheet IDs; the older value `"1"` means the sheet that was current.
- **Sheets from before v1.18:** a sheet already set up gets its sheet title as its nickname on the first load.
- **Remove this sheet** (main screen) removes only the current one; removing the last sheet clears everything as before. **Forget everything** (setup screen) clears all.

### 12.15 Own return in each holding's title (v1.19)
A holding with deposits in the Deposits tab shows its own yearly return so far next to its name, as a pill.
- **How it's calculated:** it is the same money-weighted figure as the popup's "Yearly return so far" (`impliedReturn`, like XIRR). Each deposit counts from its own date up to today's `current_amount`, in the holding's own currency.
- **Colour:** green for positive, red for negative. The strength scales with the size: full strength at +15% a year or −10% a year, and white text at about 55% strength or more.
- **When it's missing:** there is no pill without deposits, or with less than about two months of history.
- **Example data:** an account that lost value shows the red case.

### 12.16 Fund shares, expected yearly cost, Pensia-Net (v1.20)
**Fund numbers with shares.** `fund_number` takes `(id,share%),(id,share%)`. The shares are scaled to add up to 100%. The older forms `id` and `id, id` (equal shares) still work.
- A holding's return is Σ share × (official 5-year average, or the sheet's return for a fund without one).
- The official-returns chart weights each fund's figure the same way.
- The popups show each fund's share.

**Pension tab.** It takes the optional `fund_number` and `expected_yearly_cost`. Pension fund numbers are looked up in Pensia-Net (resource `6d47d6b5-…`) in the same single request per database. `returnPct` becomes the weighted official 5-year average, falling back to `yearly_return_pct` for a fund without one. The pension popup shows the per-fund official data, with the fund-average accumulation fee next to the user's.

**`expected_yearly_cost`** (Holdings and Pension, optional) is the provider's expected yearly cost. In Hebrew it is *שיעור עלות שנתית צפויה*: the management fee plus the fund's direct investment expenses, as a % of the balance. It is one value, or one per fund in the same `(value,share%)` form; `?` or a non-number means unknown.
- The popups show the weighted total, or "not known" if any part is unknown, plus the parts.
- It is not used in the projection: official returns are already net of these costs.
- The open data on data.gov.il does not include direct investment expenses, so the app cannot fill in a `?`.

### 12.17 Model corrections (v1.21)
**Management fee.** Official Gemel-Net and Bituach-Net returns are after the fund's direct investment expenses but **before** the member's own management fee. The same is assumed for `return_5y_avg_pct`.
- Each month a holding grows by (return × scenario factor − `management_fee_pct`) a year.
- The Stock reinvestment holding uses the value-weighted net returns of the investment holdings.
- `expected_yearly_cost` is display only. It already includes the direct expenses, so it is not subtracted.

**Real capital gains.** With inflation on, the cost basis of `capital_gain` holdings rises with the inflation rate each month, so the 25% applies to the real gain only, as Israeli law does for these holdings. Foreign-currency holdings use the same rule as a simplification. With inflation off, the model assumes no inflation, so the basis stays.

**Pension tax** is worked out per owner, in today's money (the pension at pension age ÷ inflation), because the ceiling, brackets and credit point move with the consumer price index.
- **Exempt part:** min(pension, ceiling) × `pension_exempt_pct` is tax free (Amendment 190: 57.5% in 2026, 62.5% in 2027, 67% from 2028).
- **The rest** is taxed with the 2026 monthly brackets: 10% to ₪7,010; 14% to ₪10,060; 20% to ₪19,000; 31% to ₪25,100; 35% to ₪46,690; 47% to ₪60,130; 50% above, including the 3% surtax.
- **Credit points:** less `pension_tax_credit_points` × ₪242 (default 2.25). The old `pension_tax_rate_pct` key is no longer read.
- **Not modelled:** health and national insurance on the pension; tax on the old-age allowance itself; spreading lump sums.

**Pre-retirement allowance.** It is your own money, so no income tax. Each month it is taken from liquid holdings in proportion to their value. The tax on the gain sold, at capital gains rate or none for study funds, comes out with it, so the allowance is net.

**Known simplifications, kept on purpose:**
- The Intel shares' whole value is taxed at the marginal rate. Under section 102 the growth after the grant would be capital gain.
- Withdrawals are proportional, not the most tax-efficient order.
- An investment provident fund taken as an annuity after 60 is tax free; the model treats it as a lump-sum sale.
- Projected returns: a fund with no official 5-year figure (a track under 5 years old) uses the sheet's estimate (`return_5y_avg_pct`), not its 1–3-year history, which would overstate long-term growth (v1.39; v1.35–1.38 used the 3-year average).

### 12.18 Inflation on by default; tax document (v1.22)
- **Inflation:** the app always starts with inflation on, whatever `inflation_enabled` says (blank now also means on). Turning it off opens a dialog that explains why: savings look bigger, pension tax is too high, and capital gains are taxed in full. It offers "Keep it on" as the main button and "Turn off anyway". Turning it back on is one tap. Off is a what-if for the session and is never saved.
- **Example household:** retires at 57 on ₪16,000 a month and saves ₪5,500 a month, so with inflation on the moderate scenario is still funded but limited by early retirement, and the pessimistic one is short.
- **`docs/TAXES.md`** and **`TAXES.he.md`** explain every return and tax rule, the assumptions and what isn't modelled. They're linked from the manuals and READMEs.

### 12.19 Editing holdings from the app (v1.23)
The holding popup has **✏️ Edit**, and the Holdings panel has **➕ Add holding**.
- **The form** shows the main fields (name, type, value, currency, owner, provider), with the rest under "More fields". Only columns that exist in the sheet appear. Required fields are name, type and value.
- **Locked fields:** before editing, the app reads the row as typed (`valueRenderOption=FORMULA`). Formula cells are shown disabled and are never written.
- **Save** writes the form's cells in one `values:batchUpdate`. If `current_amount` changed, it also sets `last_updated` to today.
- **Add** goes to the first row after the last holding, with the next `H<n>` id and a default `tax_type` from the type. Formulas from the last holding's row are copied, row references moved, into cells that are empty in the new row, so the sheet's own calculated columns keep working. If that row isn't free, it appends instead.
- **Remove** clears the row's typed cells and keeps the row and its formulas, so references elsewhere don't break. Deposits for the holding stay in the Deposits tab.
- Typed text starting with `=` is stored as text, never as a formula.
- Example mode saves nothing.

**Next:** the same for goals, loans, pension funds, and saving Settings what-ifs.

**v1.25 (first panel):** renamed "Current status" (Hebrew "מצב נוכחי"). Post-tax stays the big figure; below it, pre-tax and free to spend today sit side by side as two tiles (free in green); "after debts", when there are loans, takes a full-width tile under them. The ➕/➖ and 🤔 tip now comes before the inflation warning.

**v1.26 (Holdings overview, vendor colours, inflation bar):**
- Holdings panel, top, inside the panel (seen only when open): **Overview**. A donut of money by type (included holdings, before tax) with its list as legend and table; slices and list in a fixed type order, each type a fixed palette slot (8-slot categorical palette checked for colour-blind and normal-vision separation, light and dark; past 8 → grey "Other"). Then **Exposure**: two 100% bars, *Stocks* (in / not in / unknown) and *Abroad* (abroad or foreign currency / Israel / unknown), in money. Per holding: the official `STOCK_MARKET_EXPOSURE` / `FOREIGN_EXPOSURE` share (weighted by track) when there is one; else shares count as 100% stocks, cash as 0%; shares and cash count as abroad when their currency is not ILS; anything else is unknown. Pension is not included (`src/model/exposure.ts`).
- Official returns chart: columns coloured **by vendor**. Vendors take slots in the order they first appear in the Holdings tab (among holdings with a fund number), so a vendor keeps its colour; from the 9th on, and holdings without a vendor, are grey "Other". The legend lists vendors.
- Inflation bar, when on: "Turn off" and 🤔 sit side by side, so the bar is one line.

**v1.27 (Goals review):**
- Goals panel, top: **📝 Review goals** opens a step-by-step window. One screen per goal (every goal except early retirement and the rainy day fund, plus goals added in the app but not saved), with a progress bar, **Back** / **Next**, and **Remove this goal** (toggles; a removed goal is greyed out). **Skip to new goals ⏭** on every goal screen jumps to the add step (v1.27.1; what was typed on that goal is kept). Fields: name*, Hebrew name, amount* (today's money), year*, month, repeat every N years, until year, pay out on due date, description. Next checks the same rules as adding a goal; Back keeps what was typed.
- After the last goal: **Add a new goal?** — add as many as wanted (each listed with Remove); text typed but not added is added on Finish.
- **Summary**: Changed (with the changed fields), Removed and New, the columns that will be added, and "Write these changes to your sheet?" with **Write to sheet**, **Back** and **Discard changes**. Nothing is written before Write; closing the window discards the review. Example mode can't write.
- Writing (`src/sheets/goals.ts`): one batch for new header cells (`name_he`, `description`, and the repeat columns if needed, added after the last header column) and the changed cells of existing goals (only changed fields; formula cells never written); removed goals have their typed cells cleared (the row stays, like removing a holding); new goals are appended in the (extended) column order with the next G ids and priorities. Then the sheet is reloaded.
- New optional Goals columns: `name_he` (shown instead of the name in Hebrew; blank = the built-in translation) and `description` (shown in the goal's popup).

**v1.28 (Delta report import):**
- Holdings panel: **📄 Import Delta report** picks a PDF. The PDF is read **on the device** with pdf.js (`src/import/pdf.ts`, loaded only when used and not kept in the offline cache); nothing is uploaded. A locked PDF asks for its password (Delta's: the last 4 digits of the ID number) and asks again if it's wrong.
- Parsing (`src/import/delta.ts`, pure, from positioned text): summary pages ("ריכוז מוצרים" and its continuation pages, found by their "שם מסלול" / "מס' פוליסה" headers) give each product's account number (even when it wraps over two lines), status, balance, as-of month, and per track the amount and stock / foreign currency / abroad exposure; detail pages ("פירוט מוצר") give balance, as-of month, deposit and balance fees, deposits this year, managing company, and per track the official track number and returns. They are joined by account number (digits only), and tracks by name (or order).
- Proposals (`src/import/proposals.ts`): each product is matched to a Holdings or Pension row by `account_number` (digits only). Proposed, only when different: Holdings `current_amount` (ILS holdings only), `deposit_fee_pct`, `management_fee_pct`, `return_5y_avg_pct` (weighted by track amounts; only for a row with no fund number and a report with no track numbers, since v1.35), `fund_number` (one track → its number; several → `(number,share%)` with whole shares adding to 100) and `last_updated` (end of the as-of month, with a balance change); Pension `current_amount_ILS`, `deposit_fee_pct`, `accumulation_fee_pct`, `fund_number`. Two kinds start **unticked** with a warning: a fee that drops to exactly 0% (usually not reported), and track numbers of insurance policies (the insurer's own numbers may not be the official fund number).
- Review window: grouped by holding (sheet name, tab, last 4 digits, status; "end of term" is flagged), each change "old → new" with a tick box; Select all / none; funds already up to date; funds in the report with money but not in the sheet (to add by hand); empty accounts skipped. **Write N selected changes** writes only the ticked cells in one request, never a formula cell (those are listed as not written), then reloads. Example mode can't write.
- Not covered by Delta reports: brokerage accounts, bank accounts and stock plans.

**v1.29:**
- Delta import: the **📄 Import Delta reports** button is at the top of the Holdings panel; the file picker takes several PDFs (e.g. one per family member). They are read one after another (each asks for its own password if locked), their pages parsed together, so each fund appears once; the subtitle says how many reports were read.
- When done (after writing, or at once when nothing needs changing), the window lists **Not in the report**: every Holdings and Pension row that no fund of the reports matched, to update by hand.
- Every panel and sub-panel (holding groups included) starts closed when the app opens, whatever was open last time.

**v1.30 (Delta import review, redesigned):**
- Top: which reports were read and as of which month, then four tiles (tap to jump): **To update**, **Up to date**, **No data**, **Not in your sheet**; the privacy note.
- **Every** Holdings and Pension row is a card, in three sections: *To update* (amber, "N changes"), *Up to date* (green), *No data in the report* (grey, with the reason: no account number in the sheet / Delta doesn't cover brokerage, bank or stock accounts / not in the report). Then the report's funds that aren't in the sheet (blue, "New"), with their type in the app's language.
- A change shows its label, old (struck out) → new, and how much it moves ("+₪37,565 (+1.9%)", "−0.15 pts"); dates in words; tracks one per line as "number · share". Doubtful changes keep their ⚠️ note and start unticked. A matched card ends with what the report says: balance, return since January, deposits this year, share in stocks.
- A sticky footer: **All · None** and **Write N changes**. The window is taller than other popups. After writing, a short confirmation (what was written, and any formula cells skipped); the separate "not in the report" list is gone, since the review already shows every holding.

**v1.31 (About menu):**
- The top bar's "How it works" button is now a bigger **ℹ️ About** button. It opens a menu: 💡 How it works (the in-app page, with a way back to About), 🚀 Getting started (`docs/START`), 📖 User guide (`docs/MANUAL`), 🧾 How taxes are worked out (`docs/TAXES`), 📘 README, 🤝 Handover (`HANDOVER.md`), 📐 Technical spec (`docs/SPEC.md`) and ✉️ Send feedback (mail with version and device, never data). Each entry has a line under it and a 🤔 that shows more. Documents open in Hebrew when the app is in Hebrew and a Hebrew version exists. They link to the repository the site is published from, so off GitHub Pages only How it works and feedback are listed (with a note). The app version is at the bottom.
- Removed as redundant: the feedback link and version line at the bottom of the main screen, the feedback button on the setup screen, and the "Full user guide" link inside How it works.

**v1.31.1 (Handover as a file):** About → 🤝 Handover no longer links to GitHub. HANDOVER.md is built into the app (so it works offline and off GitHub Pages) and opens a window with **📋 Copy text**, **📤 Share file** (the phone's share sheet, where the device can share files) and **⬇️ Download HANDOVER.md**, to give to an AI assistant. On GitHub Pages the given text starts with the original repository and app address (`handoverText`), since the file itself only says "this repository".

**v1.32 (Return pill sources):** the pill under a holding's name now comes from the best source available (`returnBadge`, src/model/deposits.ts):
- **Cash** holdings (any currency): no pill.
- **Your deposits**, once the first is a year old: your yearly return (money-weighted), filled pill, as before. **Under a year**: the plain return since the first deposit, labelled "since <month>" (a few months annualized is misleading).
- **No deposits**: the fund's **official 5-year yearly average** (Gemel-Net / Bituach-Net, weighted by track), as an outlined pill labelled "5y avg".
- Otherwise no pill. Each kind has its own tooltip.

**v1.33 (Pill: pension funds, newer tracks):**
- Pension funds in the Holdings panel now have the pill too, from their official Pensia-Net figure (they have no deposits).
- The official figure falls back by period (`officialBest`): the 5-year yearly average, else the 3-year, else the return since January, so funds on new tracks still get a figure. For a fund split between tracks, the longest period every track has, weighted by share (if none covers all, the period covering the most weight). The pill says which: "5y avg", "3y avg" or "since Jan", and its tooltip says why a shorter period is shown.

**v1.35 (Official returns first; blank return cells):**
- A blank `return_5y_avg_pct` (Holdings) or `yearly_return_pct` (Pension) no longer means 0%: it means "no figure of my own". Funds (study funds, investment funds, savings plans, brokerage, pension) then use `DEFAULT_FUND_RET` = 6%; cash and stocks use 0% as before.
- The projection's per-track chain (`applyOfficial`): official 5-year average → official 3-year average → the sheet's figure → 6% (v1.39 dropped the 3-year step). The year-to-date figure is used by the pill only.
- Any part of a return taken from the 6% default shows "no official return data" on the holding or pension fund in the Holdings panel (not while official data is loading).
- Delta import no longer proposes `return_5y_avg_pct` for rows that have (or get) fund numbers.
- So the sheet's return cells can be left blank wherever official data exists.

**v1.46 (Live quotes):**
- **Two pills at the top of the main screen** (`src/sheets/live.ts`, `src/ui/live.ts`):
  - **USD:** the USD → ILS rate from Settings `USD` (the sheet's GOOGLEFINANCE cell).
  - **Your stock:** the first vested `Stocks` holding with a ticker and a quantity; price = current_amount ÷ quantity, labelled with the ticker symbol.
- **The day's change** comes from two optional Settings keys:
  - `usd_prev_close`, e.g. `=INDEX(GOOGLEFINANCE("CURRENCY:USDILS","price",WORKDAY(TODAY(),-1)),2,2)`;
  - `stock_change_pct`, e.g. `=GOOGLEFINANCE("NASDAQ:INTC","changepct")`.
  - Shown as ▲/▼ %, green or red.
- **Refresh:** every 10 seconds while the app is open and on screen, the app re-reads only Settings A:B and Holdings (one batchGet), and at once when you come back to the app. A value that changed flashes green or red. A pulsing dot marks it live; the time of the last read is in the tooltip.
- No other service is called. Quotes are as fresh as Google Finance: forex within minutes, US stocks delayed up to about 20 minutes. Setting the sheet's recalculation to "every minute" (File → Settings → Calculation) keeps those cells current.
- Example mode shows the pills without refreshing.

**v1.45 (Welcome screens):**
- **The setup screens open with a hero:**
  - an app mark (gradient tile with a rising line) and a greeting by time of day ("Good morning/afternoon/evening/night 👋", with "Welcome back ·" if this phone signed in before);
  - "Your money, one clear plan.";
  - on the first screen (sheet link) only, a short promise and four feature chips.
  - The sign-in screen uses a shorter hero, so the Google button shows without scrolling. Other steps use a compact one.
- **Sign-in card:** a Google-style button (G mark) and three reassurance lines.
- **Extra options** (template, example, forget, sign-in test) are a quiet row at the bottom.
- **The signed-in wait** is a card, not a message:
  - an animated mini chart;
  - the title "Getting your plan ready…";
  - steps: ✓ Signed in with Google → Reading your sheet (spinner) → Building your projection (marked once the sheet is read);
  - a 💡 tip that changes every 4.5 s.
  - An error replaces it with the usual message.
- Motion respects "reduce motion".

**v1.44 (Sign-in screen; Backups line):**
- **Sign-in:**
  - After Continue with Google, the button shows "Opening Google…" and can't be tapped twice.
  - Once signed in, the setup cards are hidden and the message reads "✅ Signed in with Google. Reading your sheet…" until the sheet opens.
  - (v1.44.0 also offered an automatic sign-in that switched the phone to the redirect method. It locked phones out when the redirect address wasn't registered in Google Cloud, so v1.44.1 removed it and resets every phone to the popup method once, on first start.)
- **Backups line:** the 🛟 Backups button sits on its own line above the bottom buttons. Under it: "Last backup: <date>", "Drive backups on · none yet", or "Drive backups are off". The time is kept on the phone per sheet (`bk_last`) and refreshed from Drive.

**v1.43 (History: one line a day; Backups):**
- **History:**
  - At most one line per calendar day: a later log the same day replaces that day's line (its row is rewritten).
  - The per-holding data moved into a `detail` column: compact JSON `{"H4":[value_ILS, deposited_ILS, amount, currency, rate, return %, source], …}`, about 1 KB.
  - The app no longer writes HistoryDetail, and brings an older History header up to date when it next writes.
- **🛟 Backups** (`src/sheets/backup.ts`, `src/sheets/drive.ts`, `src/ui/backups.ts`). The button is at the bottom of the main screen.
  - **What a backup is:** a JSON file `{app, format: 1, created, version, kind, sheetTitle, tabs}` with every tab of the sheet as typed (formulas as text, dates as shown), trimmed of empty ends.
  - **Drive (optional):**
    - "Turn on Drive backups" stores a choice on the phone (`drive`), and sign-in then also asks for `drive.file`, which only covers files the app creates. If Google doesn't grant it, the choice is cleared.
    - Files go to a folder "Finance Planner backups", made by the app and found by appProperties, tagged `fpBackup`, `sheet`, `kind` and `title`.
    - **Kinds:** monthly (the first load of each calendar month, if nothing was backed up that month), import (after a Delta import is written), manual (Back up now), pre-restore (before replacing tabs).
    - **Kept per sheet:** 12 monthly, 1 import, 10 manual, 3 pre-restore; older ones are deleted after each new backup.
  - **Without Drive:** "Save a backup file to this phone" downloads the same JSON; "Restore from a file on this phone" reads one.
  - **Restore:** the window lists the app's backups in Drive (this sheet's first) and shows what is in one (tabs and row counts). Then either:
    - **into a new sheet** (recommended): creates a spreadsheet with the same tabs, writes them (History RAW, the rest as typed), saves it to the phone's sheet list as "restored YYYY-MM-DD" and opens it;
    - **over this sheet:** after a confirm and a pre-restore backup (to Drive, or a file on the phone without Drive), every tab in the backup is made if missing, cleared and rewritten; other tabs stay; then the sheet reloads.
  - Not available in example mode. The CSP allows `https://www.googleapis.com`.
  - **Setup:** the Google Cloud project needs the Google Drive API enabled, as well as the Sheets API.

**v1.42 (History log):** `src/sheets/history.ts`.
- **Tabs:** `History` (one line per log: `date`, `reason` first/interval/change, totals pre/post tax, liquid post-tax, pension, free money, retirement year, projected post-tax at retirement (nominal), `fingerprint`, `app_version`) and `HistoryDetail` (one line per holding and pension fund: `date`, `id`, name, type, value and deposited in ILS, amount, currency, rate, return used, return source).
  - The app creates both tabs (with headers) on the first log, and writes values RAW, so dates stay `YYYY-MM-DD HH:mm` text.
  - Only History is read back; it isn't part of the sheet check.
- **When:** after a load has rendered, and after official returns have arrived, at most once per load:
  - `first` when History is empty;
  - `change` when the fingerprint differs from the last line's;
  - `interval` when the last line is at least `history_interval_days` old (Settings, default 7; 0 = off).
- **The fingerprint** is an FNV-1a stamp of hand-entered data: Holdings amounts, deposited, fund numbers, fees, returns, include, last_updated and quantity; Pension; Deposits; Grants; Goals; Loans.
  - Rows with a ticker or quantity have their amount left out, as it is priced live.
  - Every in-app save and Delta import reloads the sheet, so they log at once; so do edits made in the sheet itself.
- **Not logged:** in example mode; a failed write (e.g. a read-only sheet) is ignored and retried on the next load.
- **The chart:** History points older than a day become the past on the projection chart (k in months before now, in today's money when inflation is on): a shaded strip left of a dotted "Now" line, the pre- and post-tax lines through each point to today's values, and a dot per line. Year labels extend back. Nothing else in the UI changes.

**v1.41.1:** Where to put new money leaves out study funds (the owner already deposits the yearly maximum), and its Once / Every month buttons get their own line, so nothing overlaps on a narrow phone. Better track finder: each card's first line shows the money in that track (the holding's value × the track's share).

**v1.41 (Better track finder; Where to put new money):** two new panels in 🧰 Supporting tools.
- 🔍 **Better track finder** (`src/official/peers.ts`). On opening, it fetches one month (your tracks' latest) of *every* track in each database you use: one request per database, filtered by `REPORT_PERIOD`, cached for the visit. Example mode uses made-up peers (`examplePeerRecords`) and fetches nothing.
  - Each official track you hold (holdings and pension) is ranked among tracks of the same kind (`trackKind`, age band included) in the same kind of fund. For gemel and policies that is the official `FUND_CLASSIFICATION`; for pension, comprehensive or general.
  - Tracks under ₪20M are left out, except your own. Ranking is by the official 5-year average, or the 3-year one for a younger track; with neither, or fewer than 3 peers, the track isn't ranked and a note says how many.
  - Each card shows:
    - the rank ("#7 of 22 stocks tracks in study funds"), with a 🟢 top quarter / 🟡 middle / 🔴 bottom quarter chip;
    - a bar from worst to best, with the median and yours;
    - the fee members pay there, the peers' median fee, and your own fee;
    - the best 3 alternatives.
  - Weakest first.
- ➕ **Where to put new money** (`placeMoney` in `src/model/newmoney.ts`). An amount, once or every month, for N years; the years can be set from a goal's due date. Each fund or brokerage holding with a balance:
  - grows at its projection return (best 5-year return × scenario − fee), after the deposit fee in the sheet;
  - pays tax at the end: capital gains on the gain over what was paid in (income tax for `income`, none for `none`);
  - is ranked by what you keep, with the winner, what each loses against it, and a note per holding type (study fund ceiling and 6-year rule, provident fund ceiling and tax-free pension at 60, brokerage trading fees, policy exit terms).
  - Cash, stock grants and pension are left out.

**v1.40.1 (Fees per holding fits a phone):** three columns instead of four: the holding (name, balance, expected cost), the fee on balance (coloured) with the deposit fee under it, and ₪ a year. Fixed column widths, and long names without spaces wrap, so the table never scrolls sideways (checked down to 320px).

**v1.40 (Holdings side by side: 0% lines and investment type):**
- Lines whose best 5-year return is 0% (cash, stock grants at 0%) stay in the list but are never picked by **All**, **Funds** or the first view; tap one to show it.
- Each line names its **investment type** (`kindsOf` in `src/model/kind.ts`), read in this order:
  - from each official track name: stocks, general, bonds, S&P 500, index tracker, halachic, money market, age-based (with its band, e.g. ≤50);
  - else from the track's stock share (≥85% stocks, ≥30% general, else bonds);
  - else from the holding type (stock ETF, cash, single stock, track unknown).
- Several kinds are joined with +.

**v1.39 (Best 5-year return):** one definition, used by the projection and every tool:
- Per track: the **official 5-year average** (Gemel-Net, Bituach-Net, Pensia-Net); else the sheet's `return_5y_avg_pct`, now treated as an **estimate**; else **6%**, flagged "no official return data". Weighted by track share.
- The 3-year figure is no longer used for planning. It stays in the return pill.
- Where it comes from (`bestSource` in `src/official/gov.ts`): 🏛️ official, 🏛️✏️ official + estimate, ✏️ estimate, ⚪ default.
  - Holdings side by side: shown on each line and in the worked example.
  - Fees vs return: shown under each side's return while it is the picked holding's own figure.
- The details popup row is named "Best 5-year return"; the edit form's field is "Estimated 5-year return".
- Sheet estimates (owner's data, not in the repo) come from official peers: the average official 5-year return of tracks of the same kind (stock, age-based, global index) at other companies.

**v1.38 (Holdings side by side: methods and explanation):**
- **Method** (applies to every line):
  - 🌱 *Growth only* (default): today's balance × (1 + r)^N, nothing added or taken out.
  - 🗓️ *As in your projection*: each holding's balance from the main simulation, sampled yearly, with savings, deposits, goal and retirement withdrawals, and Intel sales. Pension funds use the pension panel's projection. The chart stops where the projection ends.
- **Return** (growth only):
  - *Scenario, after fees*: return × scenario factor − fee, as the projection uses; pension: return − fee on balance.
  - *Full, after fees*: return − fee.
  - *Before fees*: return.
- **🧮 How it's calculated**: the formula for the chosen method and return, worked through with the top shown line's own numbers, plus the inflation step when inflation is on.

**v1.37 (Supporting tools window):** a **🧰 Supporting tools** button at the end of the main screen opens a full-screen window of tool panels (`#toolsDlg`, `src/ui/tools.ts`). New tools go here, not on the main screen.
- ⚖️ **Fees vs return** moved here from the main screen (teaser + the full-screen calculator from v1.36).
- 📈 **Holdings side by side:** one line per holding and pension fund, each growing from today's balance at the return the projection uses (holdings: return × scenario factor − fee; pension: return − accumulation fee). There are no deposits, withdrawals or goals, so the lines compare. Inflation-adjusted when the app is.
  - "From ₪100K" starts every line at ₪100K.
  - Horizon 10, 20 or 30 years.
  - The list below is the legend, sorted by yearly return, highest first (v1.40.2; before, by end value): tap a name to show or hide its line, plus Funds / All / None.
  - Starts from ₪100K by default (v1.40.2).
  - Cash and stocks start hidden.
  - Touch or hover for any year.
- 🏷️ **Fees per holding:** a table, priciest first, with each holding's fee on balance (coloured: up to 0.3% green, to 0.7% amber, above red), fee on deposits, and ₪ a year (today's balance × fee on balance; pension funds also add a year of monthly deposits × deposit fee). The expected yearly cost, when known, sits under the name.
  - Totals: ₪ a year, and the balance-weighted average fee.
  - Cash and stock grants are left out.

**v1.36 (Fees vs return, full screen):** the panel is now a teaser (your cheapest and priciest fee) with a **⚖️ Open the fee check** button; the calculator opens in its own full-screen window (`#fcDlg`; a centred 760px window on wide screens), in numbered steps:
1. 🥊 Pick the two contenders (A and B, with ⇅ Swap).
2. 💰 Your money and time (amount, monthly deposit, a years slider with a number box).
- The verdict card is about the pricier side: ✅ worth its extra fee, ❌ isn't, 🤝 tie, or 🏆 when both charge the same. It gives the shekel gap after N years and why.
- Below it: the end-value tiles and 💸 fees paid over the years for A and B (`feesPaid` in `src/model/feecheck.ts`: each month the fee's share of that month's growth).
3. 🎯 The break-even rule, with a meter: what the pricier side needs before fees against what it earns, and how far short it is (or how much it has to spare).
- Quick what-ifs: 🤝 same return before fees, 🎯 exactly break even, ↺ back to the holdings' numbers.
- Then 📈 the growth chart (touch or hover), 🗺️ the break-even map, 🧮 the extra-fee table (the row nearest your fee gap is marked "≈ yours"), and ⚠️ the caveats as a list.

**v1.34 (Fees vs return panel):** a new panel, ⚖️ **Fees vs return**, in "Your money & goals" after Loans (`src/ui/feecheck.ts`, maths in `src/model/feecheck.ts`). Pick A and B from your holdings and pension funds (cash left out) or "My own numbers"; a pick fills in its return before fees (the figure the projection uses), its management fee (accumulation fee for a pension fund) and, for A (or B when A is your own), the amount. Every number can then be changed; the pick stays selected. It starts with the cheapest holding as A and the priciest as B. Shown: net returns, the verdict, the break-even return (A's return plus B's extra fee), both end values and the difference, a growth chart with the gap shaded (hover for any year), a break-even map with your point, and the cost of +0.1% to +1% a year in fees after 10, 20 and 30 years. Monthly compounding with deposits at each month's end. Tax and a pension fund's fee on deposits are not included. Nothing is saved or written to the sheet.

