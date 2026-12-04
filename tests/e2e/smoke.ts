// End-to-end smoke test against a built app (npm run build && npm run preview).
// Google is mocked: the sign-in library (popup method) and the OAuth page
// (redirect method) hand back a fake token, and the Sheets API is served from
// the fictional fixture. Run: npx tsx tests/e2e/smoke.ts [url] [outDir]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { goalsRows, holdingsRows, pensionRows, settingsRows } from '../fixture';
import { T } from '../../src/ui/i18n';
// Resolved with require so a globally installed Playwright works too (set NODE_PATH).
const { chromium, devices } = createRequire(import.meta.url)('playwright') as typeof import('playwright');

const URL0 = process.argv[2] ?? 'http://localhost:4173/';
const OUT = process.argv[3] ?? '.';
const SHEET = 'TESTSHEET_abcdefghijklmnopqrstuvwxyz0123';
const CLIENT = 'test-client-123.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
// History logging is off for most of the run (so the write checks stay exact); section 5d turns it on.
const settings = [...settingsRows.map((r) => (r[0] === 'display_currency' ? ['display_currency', 'USD'] : r)), ['history_interval_days', 0]];
// The fixture plus the newer features: a recurring goal (repeat columns) and a Loans tab.
const goalsX = [[...goalsRows[0], 'repeat_every_years', 'repeat_until_year'], ...goalsRows.slice(1), ['G7', 'Family vacation', 15000, 2027, 8, 7, '', 1, '', 1, 2032]];
const loansX = [
  ['id', 'name', 'owner', 'kind', 'balance_ILS', 'interest_rate_pct', 'monthly_payment_ILS', 'repay_year', 'repay_month', 'notes'],
  ['L1', 'Car loan', 'P1', 'installments', 36000, 4, 1500, '', '', ''],
  ['L2', 'Loan from parents', 'P2', 'lump_sum', 50000, 0, '', 2029, 9, ''],
];
const depositsX = [
  ['deposit_id', 'holding_id', 'date', 'amount', 'currency', 'notes', 'holding_name'],
  ['D1', 'H3', 30000, 25000, 'USD', 'first', 'Broker C'],
  ['D2', 'H3', '2024-05-10', 15000, 'USD', '', 'Broker C'],
];
// fund_number for the official-data lookup (made-up figures in the data.gov.il mock below).
const holdingsX = holdingsRows.map((r, i) => [...r, i === 0 ? 'fund_number' : r[0] === 'H2' ? 1111 : r[0] === 'H4' ? '(22,25%),(33,75%)' : '', i === 0 ? 'short_name' : r[0] === 'H2' ? 'INV-B' : '']);
// Account numbers that the made-up Delta report (tests/fixtures/delta-fake.pdf) also has.
const accCol = (holdingsRows[0] as string[]).indexOf('account_number');
holdingsX.forEach((r) => r[0] === 'H2' && (r[accCol] = '7712345'));
let govCalls = 0;
let peerCalls = 0;
let sheetsDelay = 0;
const driveCalls: string[] = [];
let driveFiles: { id: string; name: string; createdTime: string; size: string; appProperties: Record<string, string>; content: string }[] = [];
// Cells that are formulas in the mock sheet (as typed): Broker C's deposited_amount.
const depCol = String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf('deposited_amount'));
const formulaCells: Record<string, string> = { ['Holdings!' + depCol + '4']: '=SUMIFS(Deposits!D:D,Deposits!B:B,A4)' };
// Pension 1 has two funds: 44 is in the Pensia-Net mock (7.5%), 55 is not (falls back to the sheet's 5%).
const pensionX = pensionRows.map((r, i) => [...r, i === 0 ? 'fund_number' : r[0] === 'P1' ? '(44,50%),(55,50%)' : '', i === 0 ? 'expected_yearly_cost' : r[0] === 'P1' ? '(0.3,50%),(?,50%)' : r[0] === 'P2' ? 0.42 : '', i === 0 ? 'account_number' : r[0] === 'P1' ? '55501234-2' : '']);
let tabs: Record<string, unknown[][]> = { Settings: settings, Holdings: holdingsX, Goals: goalsX, Pension: pensionX, Loans: loansX, Deposits: depositsX, Grants: [['grant_id', 'holding_id', 'date', 'shares', 'notes']] };
let sheetsMode: 'ok' | 'ratelimit' | 'offline' = 'ok';
const writes: { method: string; url: string; body: unknown }[] = [];
let badAuth = 0;
let sheetCalls = 0;
const aiCalls: { url: string; key: string; body: { systemInstruction: { parts: { text: string }[] }; contents: { role: string; parts: { text: string }[] }[] } }[] = [];
let aiMode: 'ok' | 'limit' | 'busy' = 'ok';
const fail = (m: string) => { console.error('FAIL: ' + m); process.exitCode = 1; };
const ok = (c: unknown, m: string) => (c ? console.log('ok   ' + m) : fail(m));

const FAKE_GIS = `window.google={accounts:{oauth2:{initTokenClient:function(c){return{requestAccessToken:function(){
  if(c.client_id!==${JSON.stringify(CLIENT)})return c.error_callback({type:'bad_client'});
  setTimeout(function(){c.callback({access_token:'FAKE',expires_in:3599,scope:c.scope})},20)}}}}}};`;

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  // Holding groups start closed. The first time they appear on a page load (and only then), open them
  // all, so the checks can tap rows; closing one and keeping it closed is checked below. Each load also
  // records whether everything started closed, before this opened anything.
  await ctx.addInitScript(() => {
    const w = window as unknown as { __startClosed?: boolean; __opened?: boolean };
    new MutationObserver(() => {
      const gs = document.querySelectorAll<HTMLDetailsElement>('#hl details.hgd');
      if (w.__opened || !gs.length) return;
      w.__opened = true;
      w.__startClosed = [...document.querySelectorAll<HTMLDetailsElement>('details')].every((d) => !d.open);
      gs.forEach((d) => (d.open = true));
    }).observe(document, { childList: true, subtree: true });
    // An older version remembered open groups: that must be ignored now.
    localStorage.setItem('fp_hold_open', JSON.stringify(['study_fund', 'fund', 'trading', 'bank', 'stocks', 'pension']));
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on('dialog', (d) => d.accept());

  await ctx.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_GIS }));
  await ctx.route('https://accounts.google.com/o/oauth2/**', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    ok(q.get('response_type') === 'token' && q.get('scope')!.split(' ')[0] === SCOPE && q.get('client_id') === CLIENT, 'redirect method: token request with the Sheets scope and the entered client ID');
    const back = `${q.get('redirect_uri')}#access_token=FAKE&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(SCOPE)}&state=${q.get('state')}`;
    await route.fulfill({ status: 302, headers: { location: back } });
  });
  await ctx.route('https://oauth2.googleapis.com/revoke**', (r) => r.fulfill({ json: {} }));
  await ctx.route('https://aistudio.google.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>AI Studio (mock)</p>' }));
  await ctx.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const r = route.request();
    const body = r.postDataJSON() as { systemInstruction: { parts: { text: string }[] }; contents: { role: string; parts: { text: string }[] }[] };
    aiCalls.push({ url: r.url(), key: r.headers()['x-goog-api-key'], body });
    if (r.headers()['x-goog-api-key'].includes('BUSY') || aiMode === 'busy') return route.fulfill({ status: 503, json: { error: { message: 'The model is overloaded. Please try again later.' } } });
    if (r.headers()['x-goog-api-key'].includes('NOCREDIT')) return route.fulfill({ status: 402, json: { error: { message: 'Your prepayment credits are depleted. Please go to AI Studio at https://ai.studio/projects to manage your project and billing.' } } });
    if (aiMode === 'limit') return route.fulfill({ status: 429, json: { error: { message: 'Resource exhausted' } } });
    const q = body.contents[body.contents.length - 1].parts[0].text;
    return route.fulfill({ json: { candidates: [{ content: { parts: [{ text: q === 'ping' ? 'OK' : `**Answer** to: ${q}` }] } }] } });
  });
  await ctx.route('https://data.gov.il/**', async (route) => {
    govCalls++;
    const q = new URL(route.request().url()).searchParams;
    const filters = JSON.parse(q.get('filters')!) as { FUND_ID?: number[]; REPORT_PERIOD?: number };
    const rid = q.get('resource_id')!;
    const db = rid.startsWith('c6c6') ? 'bituach' : rid.startsWith('6d47') ? 'pensia' : 'gemel';
    const known: Record<string, number> = { 'gemel:1111': 9.4, 'bituach:22': 12, 'gemel:33': 10, 'pensia:44': 7.5 };
    // Better track finder: one month of every track; each known one with 5 made-up peers of the same kind (48% stocks).
    const ids = filters.FUND_ID ?? Object.keys(known).filter((k) => k.startsWith(db + ':')).map((k) => +k.split(':')[1]);
    if (filters.REPORT_PERIOD) {
      peerCalls++;
      const records = ids.flatMap((id) => [0, 1, 2, 3, 4, 5].map((i) => ({
        FUND_ID: i ? id * 100 + i : id, FUND_NAME: i ? `Mock peer ${id}-${i}` : 'Mock fund ' + id, REPORT_PERIOD: filters.REPORT_PERIOD,
        AVG_ANNUAL_YIELD_TRAILING_5YRS: i ? known[db + ':' + id] + 2.5 - i : known[db + ':' + id], AVG_ANNUAL_YIELD_TRAILING_3YRS: 11,
        AVG_ANNUAL_MANAGEMENT_FEE: 0.5 + i / 10, TOTAL_ASSETS: 1000, STOCK_MARKET_EXPOSURE: 480, FOREIGN_EXPOSURE: 520,
      })));
      return route.fulfill({ json: { success: true, result: { records } } });
    }
    const records = ids.filter((id) => known[db + ':' + id] != null).map((id) => ({
      FUND_ID: id, FUND_NAME: 'Mock fund ' + id, REPORT_PERIOD: 202610, AVG_ANNUAL_YIELD_TRAILING_5YRS: known[db + ':' + id], AVG_ANNUAL_YIELD_TRAILING_3YRS: 11,
      YEAR_TO_DATE_YIELD: 6.5, AVG_ANNUAL_MANAGEMENT_FEE: 0.66, TOTAL_ASSETS: 1000, STOCK_MARKET_EXPOSURE: 480, FOREIGN_EXPOSURE: 520,
    }));
    return route.fulfill({ json: { success: true, result: { records } } });
  });
  // Google Drive (backups): a list, a folder, multipart uploads, downloads and deletes, all in memory.
  await ctx.route('https://www.googleapis.com/**', async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    driveCalls.push(r.method() + ' ' + u.pathname + (u.searchParams.get('uploadType') ? '?' + u.searchParams.get('uploadType') : ''));
    if (r.headers()['authorization'] !== 'Bearer FAKE') badAuth++;
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const body = r.postData() ?? '';
      const parts = body.split(/--fpb\w+/).map((x) => x.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, ''));
      const meta = JSON.parse(parts[1]);
      const f = { id: 'f' + (driveFiles.length + 1), name: meta.name, createdTime: new Date(Date.now() + driveFiles.length).toISOString(), size: String(parts[2].length), appProperties: meta.appProperties, content: parts[2] };
      driveFiles.push(f);
      return route.fulfill({ json: f });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (m && r.method() === 'DELETE') { driveFiles = driveFiles.filter((f) => f.id !== m[1]); return route.fulfill({ status: 204, body: '' }); }
    if (m && u.searchParams.get('alt') === 'media') return route.fulfill({ body: driveFiles.find((f) => f.id === m[1])?.content ?? '' });
    if (u.pathname === '/drive/v3/files' && r.method() === 'POST') return route.fulfill({ json: { id: 'folder1' } });
    const q = u.searchParams.get('q') ?? '';
    if (/fpFolder/.test(q)) return route.fulfill({ json: { files: driveFiles.some((f) => f.id === 'folder1') ? [{ id: 'folder1' }] : [] } });
    const sheet = /key='sheet' and value='([^']+)'/.exec(q)?.[1];
    const list = driveFiles.filter((f) => !sheet || f.appProperties?.sheet === sheet).sort((a, b) => b.createdTime.localeCompare(a.createdTime));
    return route.fulfill({ json: { files: list.map(({ content: _c, ...f }) => f) } });
  });
  await ctx.route('https://sheets.googleapis.com/**', async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    sheetCalls++;
    if (r.headers()['authorization'] !== 'Bearer FAKE') badAuth++;
    // Mocked routes still answer under setOffline, so drop the request like a dead network would.
    if (sheetsDelay) await new Promise((res) => setTimeout(res, sheetsDelay));
    if (sheetsMode === 'offline') return route.abort('internetdisconnected');
    if (sheetsMode === 'ratelimit') return route.fulfill({ status: 429, json: { error: { message: 'Quota exceeded' } } });
    if (r.method() !== 'GET') {
      const path = decodeURIComponent(u.pathname);
      const body = r.postDataJSON();
      writes.push({ method: r.method(), url: path, body });
      // Keep what the History log adds: new tabs, their header row, appended lines.
      if (/:batchUpdate$/.test(path) && !/values:batchUpdate$/.test(path)) for (const q of body.requests ?? []) if (q.addSheet) tabs[q.addSheet.properties.title] = [];
      if (/values:batchUpdate$/.test(path)) for (const x of body.data ?? []) {
        const tn = String(x.range).split('!')[0].replace(/'/g, '');
        if (tabs[tn] && !tabs[tn].length) tabs[tn].push(...x.values);
      }
      const put = /\/values\/'(History)'!A(\d+)$/.exec(path);
      if (put && r.method() === 'PUT' && tabs.History) tabs.History[+put[2] - 1] = body.values[0];
      const ap = /\/values\/'([^']+)'!A1:append$/.exec(path);
      if (ap && /^History/.test(ap[1]) && tabs[ap[1]]) tabs[ap[1]].push(...body.values);
      return route.fulfill({ json: {} });
    }
    // Single-cell formula read (deposited_amount before a deposit): the mock sheet has no formulas.
    const one = /\/values\/'([^']+)'!([A-Z]+)(\d+)$/.exec(decodeURIComponent(u.pathname));
    const rowR = /\/values\/'([^']+)'!A(\d+):[A-Z]+\d+$/.exec(decodeURIComponent(u.pathname));
    if (rowR && u.searchParams.get('valueRenderOption') === 'FORMULA') {
      const t = tabs[rowR[1]] ?? [];
      const r = +rowR[2];
      const vals = [...((t[r - 1] as unknown[]) ?? [])].map((v, i) => formulaCells[`${rowR[1]}!${String.fromCharCode(65 + i)}${r}`] ?? v);
      return route.fulfill({ json: { values: [vals] } });
    }
    if (one && u.searchParams.get('valueRenderOption') === 'FORMULA') {
      const t = tabs[one[1]] ?? [];
      const ci = one[2].charCodeAt(0) - 65;
      return route.fulfill({ json: { values: [[t[+one[3] - 1]?.[ci] ?? '']] } });
    }
    if (u.searchParams.get('fields')) return route.fulfill({ json: { properties: { title: 'Test sheet' }, sheets: Object.keys(tabs).map((title) => ({ properties: { title } })) } });
    const ranges = u.searchParams.getAll('ranges');
    return route.fulfill({ json: { valueRanges: ranges.map((x) => ({ values: tabs[x.split('!')[0].replace(/'/g, '')] ?? [] })) } });
  });
  const txt = async (s: string) => ((await page.textContent(s)) ?? '').replace(/[⁦⁩]/g, '');
  // The feedback mail link, from the About menu (opened and closed again).
  const feedbackHref = async () => {
    await page.click('#aboutBtn');
    const h = await page.getAttribute('#dlgB a.abmain[href^="mailto:"]', 'href');
    await page.click('#dlgX');
    return h;
  };

  // 0. Example mode: no sign-in, no Google calls, nothing saved.
  await page.goto(URL0);
  await page.click('#demoGo');
  await page.waitForSelector('#app:not([hidden])');
  await page.waitForFunction(() => document.getElementById('fm')!.textContent!.includes('₪'));
  ok(await page.isVisible('#demoBar'), 'example mode: banner shown');
  ok(!!(await feedbackHref()), 'feedback is in the About menu in example mode too');
  ok((await txt('#fn')).includes('Limited by Early retirement'), 'example mode: free money limited by early retirement: ' + (await txt('#fm')));
  ok(!(await page.$eval('#pProj', (d) => (d as HTMLDetailsElement).open)), 'example mode starts with the projection closed too');
  await page.evaluate(() => ((document.getElementById('pProj') as HTMLDetailsElement).open = true));
  await page.selectOption('#sc', 'pes');
  await page.waitForFunction(() => /Saving about/.test(document.getElementById('fn')!.textContent!));
  ok(true, 'example mode, Pessimistic: ' + (await txt('#fn')));
  await page.selectOption('#sc', 'mod');
  await page.evaluate(() => ((document.getElementById('pRet') as HTMLDetailsElement).open = true));
  await page.click('#rb2');
  ok((await txt('#gm')) === 'This is example data, so nothing is saved.', 'example mode: save buttons save nothing');
  await page.evaluate(() => ((document.getElementById('pHold') as HTMLDetailsElement).open = true));
  ok((await page.locator('#ofc svg .ofc-col').count()) === 4 && (await txt('#ofc')).includes('Example: these official figures are made up.'), 'example mode shows the official returns chart with made-up figures (no network): ' + (await page.locator('#ofc svg .ofc-col').count()));
  ok(govCalls === 0, 'example mode does not call data.gov.il');
  ok((await page.$$eval('#ofc .ofnm', (e) => e.map((x) => x.textContent).sort().join(','))) === 'Investment fund ...4821,KIDS,Study fund (Alex),Study fund (Sam)', 'example chart labels: short_name, else the holding name: ' + (await page.$$eval('#ofc .ofnm', (e) => e.map((x) => x.textContent).sort().join(','))));
  ok((await page.locator('#hl details.hgd').count()) === 6, 'example shows all six holding groups');
  const pill = (name: string) => page.$eval(`#hl .g:has(b:text-is("${name}")) .rp`, (e) => e.className + ' ' + e.textContent).catch(() => 'none');
  ok(/^rp up( strong)? \+\d+\.\d%$/.test(await pill('Investment fund ...4821')) && /^rp down( strong)? −\d+\.\d%$/.test(await pill('Old foreign account')), 'holding titles show their own yearly return: green when up, red when down: ' + (await pill('Investment fund ...4821')) + ' / ' + (await pill('Old foreign account')));
  ok(/^rp up( strong)? off \+\d+\.\d% · 5y avg$/.test(await pill('Study fund (Alex)')), 'without deposits, the official 5-year average shows instead, outlined and labelled: ' + (await pill('Study fund (Alex)')));
  ok((await pill('Checking and deposits')) === 'none', 'cash has no return pill');
  ok((await page.locator('#bk .ov svg path').count()) === (await page.locator('#bk .bk').count()) && (await page.locator('#bk .bk').count()) >= 3 && (await page.locator('#ex .exr').count()) === 2, 'holdings overview: a donut slice per type in the list, and stock and foreign exposure: ' + (await txt('#ex .exk')));
  await page.locator('#pHold').screenshot({ path: OUT + '/example-holdings.png' });
  await page.screenshot({ path: OUT + '/example.png', fullPage: true });
  await page.click('#demoExit');
  await page.waitForSelector('#setupSheet:not([hidden])');
  ok((await page.isVisible('#hero')) && (await page.locator('#heroChips li').count()) === 4 && (await txt('.hero-t')) === 'Your money, one clear plan.', 'first screen: a welcome with the app mark, a promise and four feature chips');
  await page.screenshot({ path: OUT + '/welcome.png' });
  ok(sheetCalls === 0 && writes.length === 0, 'example mode made no Google calls');
  await page.goto(URL0 + '?example');
  await page.waitForSelector('#app:not([hidden])');
  ok(await page.isVisible('#demoBar'), 'the ?example link opens example mode directly');
  await page.click('#demoExit');

  // 1. First run: sheet link → client ID → sign in → checklist → planner.
  await page.goto(URL0);
  ok(await page.isVisible('#setupSheet'), 'first run asks for the sheet link');
  ok(await page.isVisible('#aboutBtn') && !(await page.$('#fbBtn2')) && !(await page.$('#fbBtn')) && !(await page.$('#helpBtn')), 'the About button is on the setup screen; the old feedback and help buttons are gone');
  await page.click('#aboutBtn');
  const abItems = await page.$$eval('#dlgB .abmain b', (e) => e.map((x) => x.textContent));
  ok((await txt('#dlgT')) === 'About' && abItems.join('|') === 'How it works|Handover|Send feedback' && (await txt('#dlgB')).includes('Links to the guides appear in the published app'), 'About lists How it works, the handover file and feedback (the guides link only on GitHub Pages): ' + abItems.join('|'));
  await page.click('#dlgB [data-abq="0"]');
  ok(await page.isVisible('#abm0') && (await txt('#abm0')).includes('A short explanation inside the app'), 'each entry has a 🤔 that shows more about it');
  await page.screenshot({ path: OUT + '/popup-about.png' });
  // The handover file is in the app itself: copy it or download it, nothing to fetch.
  await page.click('#dlgB button.abmain:has-text("Handover")');
  ok((await txt('#dlgT')) === 'Handover file' && /HANDOVER\.md · \d+ KB · in English/.test(await txt('#dlgB .dsub')), 'Handover opens the file window: ' + (await txt('#dlgB .dsub')));
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.click('#hoCopy');
  await page.waitForFunction(() => document.getElementById('hoMsg')!.textContent!.startsWith('Copied'));
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  ok(copied.startsWith('# Handover: start your own copy of Finance Planner') && copied.includes('For the AI assistant reading this first'), 'Copy puts the whole handover file on the clipboard (' + copied.length + ' characters)');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#hoDl')]);
  const dlPath = await dl.path();
  ok(dl.suggestedFilename() === 'HANDOVER.md' && !!dlPath && readFileSync(dlPath, 'utf8') === copied, 'Download saves the same text as HANDOVER.md');
  await page.screenshot({ path: OUT + '/popup-handover.png' });
  await page.click('#abBack');
  await page.click('#dlgB button.abmain[data-ab="0"]');
  ok(!(await page.isVisible('#aiBtn')), 'no Ask AI button on setup screens');
  ok((await txt('#dlgT')) === 'How it works' && /Settings:.*save each month and each year/.test(await txt('#dlgB')) && /Holdings:/.test(await txt('#dlgB')) && /Goals:/.test(await txt('#dlgB')) && /Free money:/.test(await txt('#dlgB')), 'How it works explains what to fill in and what you get, on the first screen');
  await page.click('#abBack');
  ok((await txt('#dlgT')) === 'About', 'How it works leads back to About');
  await page.click('#dlgB button.abmain[data-ab="0"]');
  ok(await page.evaluate(() => { const d = document.getElementById('dlg')!.getBoundingClientRect(); return d.bottom <= window.innerHeight && d.right <= window.innerWidth; }), 'How it works fits on a phone screen');
  await page.screenshot({ path: OUT + '/popup-help.png' });
  await page.click('#dlgX');
  await page.fill('#sid', 'https://example.com/nope');
  await page.click('#sidGo');
  ok((await txt('#sidErr')).length > 0, 'rejects a non-Sheets link');
  await page.fill('#sid', `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=0`);
  await page.click('#sidGo');
  ok((await txt('#sidErr')) === 'Give this sheet a short nickname.' && (await page.isVisible('#setupSheet')), 'a new sheet link needs a nickname');
  await page.fill('#snick', 'Home');
  await page.click('#sidGo');
  ok(await page.isVisible('#setupClient'), 'then shows the guided sign-in setup');
  ok((await txt('#cid4')).includes(new URL(URL0).origin), 'setup shows the exact JavaScript origin to register');
  await page.fill('#cid', 'not-a-client-id');
  await page.click('#cidGo');
  ok((await txt('#cidErr')).length > 0, 'rejects a malformed client ID');
  await page.fill('#cid', CLIENT);
  await page.click('#cidGo');
  ok(await page.isVisible('#setupSign'), 'then asks to sign in');
  ok(/^(Good (morning|afternoon|evening|night)) 👋$/.test(await txt('#heroHi')) && (await page.isVisible('#signIn')) && (await page.$eval('#signIn', (b) => b.getBoundingClientRect().bottom <= window.innerHeight)), 'the welcome greets by time of day, and the Google button shows without scrolling: ' + (await txt('#heroHi')));
  await page.screenshot({ path: OUT + '/setup-sign.png' });
  sheetsDelay = 700;
  await page.click('#signIn');
  await page.waitForSelector('#wl:not([hidden])');
  ok(!(await page.isVisible('#signIn')) && !(await page.isVisible('#setupSign')) && !(await page.isVisible('#setupMore')) && (await page.getAttribute('#wl1', 'class')) === 'done' && (await txt('#wl1')).includes('Signed in with Google') && (await txt('#wl2')).includes('Reading your sheet') && /^💡 .{10,}/.test(await txt('#wlTip')) && !(await page.isVisible('#msg')), 'after signing in: a loading card (✓ Signed in with Google, Reading your sheet…, a tip); no sign-in button');
  await page.screenshot({ path: OUT + '/signed-in-loading.png' });
  sheetsDelay = 0;
  await page.waitForSelector('#setupCheck:not([hidden])');
  ok((await txt('#chkSum')).includes('Everything'), 'sheet check passes: ' + (await txt('#chkSum')));
  ok((await page.locator('#chkList .ck').count()) === 9, 'checklist lists the seven tabs (Loans, Deposits and Grants included) and the missing optional group and expected_yearly_cost columns');
  await page.screenshot({ path: OUT + '/setup-check.png' });
  await page.click('#openApp');
  await page.waitForSelector('#app:not([hidden])');
  await page.waitForFunction(() => document.getElementById('fm')!.textContent!.includes('₪'));
  await page.waitForFunction(() => (document.querySelectorAll('#chart path')[2]?.getAttribute('d') ?? '').length > 10);
  ok(true, 'free-money line is drawn after the panels');
  // Live pills (v1.46): USD/ILS from Settings, re-read every 10 s.
  ok((await page.isVisible('#live')) && (await page.getAttribute('#live .lv', 'title')) === 'USD/ILS' && (await txt('#live .lvv')) === '₪3.7000' && /^\d\d:\d\d:\d\d$/.test(await txt('#liveT')) && (await page.locator('#live .lvdot').count()) === 1, 'a live USD/ILS pill at the top: ' + (await txt('#live')));
  tabs.Settings = tabs.Settings.map((r) => (r[0] === 'USD' ? ['USD', '3.75'] : r));
  await page.waitForFunction(() => document.querySelector('#live .lvv')?.textContent?.includes('3.7500'), null, { timeout: 15000 });
  ok((await page.$eval('#live .lv', (e) => e.className)).includes('up'), 'within 10 seconds the pill shows the new rate, flashing up');
  tabs.Settings = tabs.Settings.map((r) => (r[0] === 'USD' ? ['USD', '3.7'] : r));
  // Little surprises: hidden without the sheet's switch; with it, the 🥚 picker (money rain is off by default on iPhone).
  ok(!(await page.isVisible('#eggBtn')), 'no 🥚 without the sheet switch');
  tabs.Settings = [...tabs.Settings, ['eggs', 1]];
  await page.click('#reload');
  await page.waitForSelector('#eggBtn:not([hidden])');
  ok((await page.locator('.egg-rain').count()) === 0, 'with eggs on in the sheet: the 🥚 shows, and on an iPhone no money rain by default');
  await page.click('#eggBtn');
  ok((await page.locator('#dlgB input[data-egg]').count()) === 4 && !(await page.isChecked('#dlgB input[data-egg=money]')), 'the 🥚 picker lists four surprises, money rain off on this iPhone');
  await page.check('#dlgB input[data-egg=money]');
  await page.waitForTimeout(7000);
  const drops = await page.locator('.egg-rain span').count();
  ok(drops >= 8 && drops < 60, 'ticking money rain starts it, and it keeps falling (still raining after 7 s, without piling up): ' + drops);
  await page.uncheck('#dlgB input[data-egg=money]');
  ok((await page.locator('.egg-rain').count()) === 0, 'unticking it stops the rain at once');
  await page.click('#dlgX');
  tabs.Settings = tabs.Settings.filter((r) => r[0] !== 'eggs');
  await page.click('#reload');
  await page.waitForSelector('#eggBtn', { state: 'hidden' });

  // 2. Panels.
  console.log('     post-tax', await txt('#post'), '| pre-tax', await txt('#pre'), '| free', await txt('#fm'));
  ok(/In USD: post-tax \$[\d,]+ · pre-tax \$[\d,]+/.test(await txt('#dcur')), 'display_currency USD shows bottom-line totals: ' + (await txt('#dcur')));
  ok((await page.locator('#cl .lg').count()) === 5, 'colored money legend has 5 lines (loan repayments added)');
  ok((await txt('#cl')).includes('Loan repayments'), 'legend shows loan repayments');
  ok((await page.locator('#chart circle').count()) >= 4 + 6 + 2, 'chart marks every goal, every vacation year and both loans: ' + (await page.locator('#chart circle').count()));
  ok(/^After debts₪[\d,]+$/.test(await txt('#debtW')), 'totals show "after debts": ' + (await txt('#debtW')));
  const postN = Number((await txt('#post')).replace(/\D/g, ''));
  ok(Number((await txt('#debt')).replace(/\D/g, '')) === postN - 86000, 'after debts = post-tax − ₪86,000 owed');
  ok((await txt('#goals .g[data-gd]:has-text("Family vacation")')).includes('every year until 2032'), 'recurring goal shows as one row: ' + (await txt('#goals .g[data-gd]:has-text("Family vacation") .lbl')));
  ok((await page.locator('#chart rect').count()) === 1, 'chart has the retirement band');
  ok(!(await page.$('#pNext')) && !(await page.$('#pBk')), 'no separate Next goals or by-type panels');
  ok(await page.evaluate(() => (window as unknown as { __startClosed?: boolean }).__startClosed === true) && (await page.evaluate(() => [...document.querySelectorAll('details.card')].filter((d) => (d as HTMLDetailsElement).open).length)) === 0, 'every panel and sub-panel starts closed, even if an older version remembered some open');
  ok((await page.evaluate(() => localStorage.getItem('fp_hold_open'))) === null, 'the old remembered open groups are forgotten');
  await page.evaluate(() => ((document.getElementById('pProj') as HTMLDetailsElement).open = true));
  ok(/Currentstatus🤔Post-tax₪[\d,]+Pre-tax₪[\d,]+Freetospendtoday₪[\d,]+Afterdebts₪[\d,]+/.test((await txt('#pToday > summary')).replace(/\s+/g, '')), 'one "today" panel shows totals and free money even when closed: ' + (await txt('#pToday > summary')).replace(/\s+/g, ' '));
  ok(await page.evaluate(() => {
    const s = document.querySelector('#pToday > summary')!;
    const r = s.getBoundingClientRect();
    const fl = s.querySelector('.freeline')!.getBoundingClientRect();
    const after = getComputedStyle(s, '::after');
    const pre = s.querySelector('.today-stats .stat')!.getBoundingClientRect();
    return after.content === '"➕"' && after.order === '9' && fl.bottom < r.bottom && Math.abs(fl.top - pre.top) < 2 && fl.left !== pre.left;
  }), 'the ➕ sits at the bottom of the closed "Current status" card; pre-tax and free money sit side by side');
  ok(await page.evaluate(() => document.getElementById('reload')!.parentElement!.id === 'sheetBar' && !!(document.querySelector('.hint')!.compareDocumentPosition(document.getElementById('inflBar')!) & Node.DOCUMENT_POSITION_FOLLOWING)), 'Reload ends the sheet selector line; the tip comes before the inflation warning');
  ok(await page.evaluate(() => !!(document.getElementById('chart')!.compareDocumentPosition(document.getElementById('sc')!) & Node.DOCUMENT_POSITION_FOLLOWING)), 'the return scenario is below the graph');
  const marker = (id: string) => page.evaluate((i) => getComputedStyle(document.querySelector(`#${i} > summary`)!, '::after').content, id);
  ok((await marker('pGoals')) === '"➕"' && (await marker('pProj')) === '"➖"', 'closed panels show ➕, open ones ➖');
  ok(await page.evaluate(() => (document.querySelector('.hint') as HTMLElement).innerText) === 'Tap ➕/➖ to open/close a panel.\nTap 🤔 for a short explanation.', 'the tip: ➕/➖ on one line, 🤔 on the next');
  await page.screenshot({ path: OUT + '/app-en.png', fullPage: true });
  await page.locator('#pToday').screenshot({ path: OUT + '/today-card.png' });

  // 2b. Inflation switch at the top, with its explanation.
  ok(await page.evaluate(() => {
    const bar = document.querySelector('.infl-bar')!;
    const first = document.querySelector('#app details.card')!;
    return bar.compareDocumentPosition(first) === Node.DOCUMENT_POSITION_FOLLOWING && !!bar.querySelector('#infl') && !document.querySelector('details #infl');
  }), 'inflation switch sits at the top of the main screen, above the totals');
  await page.click('#inflHelp');
  ok((await txt('#dlgT')) === 'Inflation: what this switch does' && /At 2\.5% a year, ₪100,000 in 2036 buys what about ₪78,120 buys today/.test(await txt('#dlgB')), 'the ? explains inflation with the current rate: ' + (await txt('#dlgB')).match(/At [^.]*\./)?.[0]);
  ok(!/\{\w+\}/.test(await txt('#dlgB')), 'no unfilled {placeholders} in the explanation');
  await page.screenshot({ path: OUT + '/popup-inflation.png' });
  await page.click('#dlgX');
  const warn = () => page.evaluate(() => document.getElementById('inflBar')!.classList.contains('warn'));
  ok(!(await warn()) && (await txt('#inflTxt')) === 'Shown in today’s money' && (await txt('#infl')) === 'Turn off', 'inflation is on by default (the sheet says 0): calm note and a Turn off button');
  await page.screenshot({ path: OUT + '/infl-on.png' });
  const fmOn = await txt('#fm');
  await page.click('#infl');
  ok((await txt('#dlgT')) === 'Turn off inflation?' && (await txt('#dlgB')).includes('Pension tax is worked out as if') && !(await warn()), 'turning it off first explains why that misleads');
  await page.screenshot({ path: OUT + '/infl-ask.png' });
  await page.click('#ioffKeep');
  ok(!(await warn()) && !(await page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open)), '"Keep it on" keeps it on');
  await page.click('#infl');
  await page.click('#ioffGo');
  ok((await warn()) && (await txt('#inflTxt')) === 'Not adjusted for inflation' && (await txt('#infl')) === 'Adjust for inflation', '"Turn off anyway" turns it off: yellow warning');
  await page.screenshot({ path: OUT + '/infl-off.png' });
  await page.waitForFunction((b) => document.getElementById('fm')!.textContent!.replace(/[⁦⁩]/g, '') !== b, fmOn);
  ok(true, 'turning inflation off recomputes free money: ' + fmOn + ' -> ' + (await txt('#fm')));
  await page.click('#infl');
  ok(!(await warn()) && !(await page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open)), 'turning it back on needs no confirmation');
  await page.click('#inflHelp');
  ok((await txt('#dlgB')).includes('Now: on'), 'the explanation shows the switch is on');
  await page.click('#dlgX');
  // The rest of the checks were written with inflation off.
  await page.click('#infl');
  await page.click('#ioffGo');

  // 2c. Feedback link.
  const fbHref = await feedbackHref();
  ok(!!fbHref && fbHref!.startsWith('mailto:feedback@example.com?subject=' + encodeURIComponent('Finance Planner feedback (v')), 'feedback opens an email to the configured address: ' + fbHref!.slice(0, 80));
  ok(decodeURIComponent(fbHref!).includes('Version: ') && !/₪|\d{5,}/.test(decodeURIComponent(fbHref!).replace(/Mozilla.*$/s, '')), 'feedback email has version and device, no amounts');

  // 2d. New layout: groups, jump bar, early retirement panel, 🤔 on every panel.
  ok((await page.locator('.grp').allTextContents()).join('|') === 'Quick look|Your money & goals|Retirement & pension|Settings', 'sections: Quick look, Your money & goals, Retirement & pension, Settings');
  ok((await page.$$eval('#app details.card', (ds) => ds.map((d) => d.id).join())) === 'pToday,pProj,pHold,pGoals,lnCard,pRet,pPen,pAss', 'panel order: today, projection, holdings, goals, loans, retirement, pension, assumptions (tools are in their own window)');
  ok(await page.evaluate(() => !!document.querySelector('#pHold #bk .bk') && document.querySelector('#pHold #bk')!.compareDocumentPosition(document.querySelector('#pHold #hl')!) === Node.DOCUMENT_POSITION_FOLLOWING), 'Holdings shows money by type above the account list');
  ok(!(await txt('.hint')).includes('💡'), 'no light bulb in the tip line');
  await page.evaluate(() => { document.querySelectorAll('details.card').forEach((d) => ((d as HTMLDetailsElement).open = false)); window.scrollTo(0, 0); });
  await page.screenshot({ path: OUT + '/sections.png', fullPage: true });
  await page.evaluate(() => ((document.getElementById('pHold') as HTMLDetailsElement).open = true));
  await page.locator('#pHold').screenshot({ path: OUT + '/holdings.png' });
  await page.evaluate(() => ((document.getElementById('pProj') as HTMLDetailsElement).open = true));
  ok(!(await page.$('#jump')) && !(await page.$('[data-go]')), 'no quick-navigation bar');
  const ver = (await page.evaluate(() => fetch('version.json', { cache: 'no-store' }).then((r) => r.json()))) as { version: string };
  ok((await txt('#verTop')) === `(v${ver.version})` && /^\d+\.\d+\.\d+$/.test(ver.version), 'the version is shown in brackets at the top and matches the site: ' + (await txt('#verTop')));
  await page.evaluate(() => ((document.getElementById('pRet') as HTMLDetailsElement).open = true));
  const retTxt = await txt('#retBody');
  ok(/Starts.*Jan 2035.*Age 55/.test(retTxt) && /StatusOn track/.test(retTxt) && /Set aside today/.test(retTxt) && /Pension then covers\d+%/.test(retTxt), 'Early retirement panel: start, status, money set aside and pension coverage');
  ok(/Age 55.*On track/.test(await txt('#retK')), 'the closed retirement panel shows age and status in its header: ' + (await txt('#retK')));
  await page.locator('#pRet').screenshot({ path: OUT + '/panel-retirement.png' });
  const keys = await page.$$eval('#app .hq[data-help]', (bs) => bs.map((b) => (b as HTMLElement).dataset.help!));
  ok(keys.length === 8 && (await page.locator('#toolsDlg .hq[data-help]').count()) === 5, 'every panel has a 🤔 button, the tools too (' + keys.length + ' + 5)');
  // 🧰 Supporting tools: a button at the end of the main screen opens a full-screen window of tool panels.
  await page.click('#toolsBtn');
  ok((await page.$eval('#toolsDlg', (d) => (d as HTMLDialogElement).open)) && (await page.$$eval('#toolsDlg details.card', (ds) => ds.map((d) => d.id).join())) === 'tFee,tProj,tFees,tFind,tPlace', 'the Supporting tools button opens the tools window: fees vs return, holdings side by side, fees per holding, better track finder, where to put new money');
  await page.click('#tProj summary h2');
  await page.waitForSelector('#tpList .tpi');
  const tpN = await page.locator('#tpList .tpi').count();
  ok(/(🏛️|✏️|⚪) [\d.]+%/.test(await txt('#tpList .tpi:first-child .tpr')) && (await txt('#tpSrc')).startsWith('Best 5-year return:'), 'each line in the list shows where its best 5-year return comes from');
  ok(tpN >= 4 && (await page.locator('#tpChart svg path').count()) === (await page.locator('#tpList .tpi:not(.off)').count()) && (await page.locator('#tpList .tpi.off').count()) >= 1, 'holdings side by side: one line per shown holding, funds first (cash off): ' + (await txt('#tpCount')));
  ok((await page.getAttribute('#tpNorm', 'aria-pressed')) === 'true', 'From ₪100K is the default');
  const tpRates = await page.$$eval('#tpList .tpi .tpr', (r) => r.map((x) => parseFloat(x.textContent!.replace(/[^\d.-]/g, ''))));
  ok(tpRates.every((v, i) => i === 0 || v <= tpRates[i - 1]), 'the list is sorted by yearly return, highest first: ' + tpRates.join(', '));
  await page.click('#tpAbs');
  const tpRates2 = await page.$$eval('#tpList .tpi .tpr', (r) => r.map((x) => parseFloat(x.textContent!.replace(/[^\d.-]/g, ''))));
  ok(JSON.stringify(tpRates2) === JSON.stringify(tpRates), 'with actual amounts too, the list stays sorted by return, not by size');
  const endAbs = await txt('#tpList .tpi:first-child b');
  await page.click('#tpNorm');
  ok((await page.getAttribute('#tpNorm', 'aria-pressed')) === 'true' && /100K/.test(await txt('#tpChart')) === false && (await txt('#tpCalc')).includes('= ₪100,000 × (1 + r)') && (await txt('#tpList .tpi:first-child b')) !== endAbs, 'normalising starts every line at ₪100K: ' + (await txt('#tpList .tpi:first-child')));
  await page.click('#tpList .tpi.off');
  ok((await page.locator('#tpList .tpi.off').count()) === (await page.locator('#tpList .tpi').count()) - (await page.locator('#tpChart svg path').count()), 'tapping a name in the list shows its line');
  await page.evaluate(() => ((document.querySelector('#tProj .tpcalc') as HTMLDetailsElement).open = true));
  ok(/Value after N years = ₪100,000 × \(1 \+ r\)N/.test(await txt('#tpCalc')) && /For example, .+: \(Best 5-year return: 🏛️ official 5-year\)r = .+ = [\d.]+%₪100,000 × \(1 \+ [\d.]+%\)20 = ₪[\d,]+/.test(await txt('#tpCalc')), '🧮 How it’s calculated: the formula, worked through for the top line: ' + (await txt('#tpCalc .tcx')));
  const topGross0 = await txt('#tpList .tpi:first-child b');
  await page.click('#tpBasis [data-b=gross]');
  ok((await txt('#tpCalc')).includes('before any fee') && (await txt('#tpList .tpi:first-child b')) !== topGross0, 'the Return choice (before fees) changes every line and the explanation');
  await page.click('#tpBasis [data-b=scen]');
  await page.click('#tpMeth [data-m=proj]');
  ok((await page.isHidden('#tpBasisW')) && (await txt('#tpCalc')).includes('balance in your main projection') && (await page.locator('#tpChart svg path').count()) >= 1, '🗓️ As in your projection: the main projection’s balances, explained; the Return choice is hidden');
  await page.click('#tpMeth [data-m=growth]');
  await page.click('#tpAll');
  const tpRows = await page.$$eval('#tpList .tpi', (r) => r.map((x) => ({ off: x.classList.contains('off'), ret: x.querySelector('.tpr')!.textContent!, kind: x.querySelector('.tpk')!.textContent! })));
  ok(tpRows.some((r) => r.off) && tpRows.every((r) => r.off === / 0%$/.test(r.ret) || (!r.off && !/ 0%$/.test(r.ret))) && tpRows.every((r) => r.kind.length > 0), 'All shows every line except 0% ones (manual only), and each line names its investment type: ' + tpRows.map((r) => r.kind).join(' | '));
  await page.click('#tpList .tpi.off');
  ok((await page.locator('#tpList .tpi.off').count()) === tpRows.filter((r) => r.off).length - 1, 'a 0% line can still be shown by tapping it');
  await page.click('#tpYrs [data-y="30"]');
  ok((await page.$$eval('#tpChart svg text', (e) => e.map((x) => x.textContent))).includes('Y30'), 'the years buttons change the horizon');
  await page.click('#tProj summary h2');
  await page.click('#tFees summary h2');
  await page.waitForSelector('#tfTbl tbody tr');
  const tfRows = await page.$$eval('#tfTbl tbody tr', (r) => r.map((x) => x.textContent));
  ok(await page.$eval('#tfTbl', (tb) => tb.scrollWidth <= tb.parentElement!.clientWidth + 1), 'the fee table fits the screen width (no sideways scroll)');
  const tfIls = await page.$$eval('#tfTbl tbody tr td:last-child', (r) => r.map((x) => Number(x.textContent!.replace(/[^\d]/g, ''))));
  ok(tfRows.length >= 3 && !tfRows.some((r) => /Checking|Intel/.test(r!)) && tfIls.every((v, i) => i === 0 || v <= tfIls[i - 1]) && /₪[\d,]+/.test(await txt('#tfTiles')), 'fees per holding: a table priciest first, no cash or stock grants, with the yearly total: ' + (await txt('#tfTiles')));
  await page.click('#tFees summary h2');
  // 🔍 Better track finder: ranks each official track against its peers (one month of every track, fetched on open).
  await page.click('#tFind summary h2');
  await page.waitForSelector('#tkBody .tkc');
  const tk = await page.$$eval('#tkBody .tkc', (c) => c.map((x) => x.querySelector('.tkr')!.textContent!));
  ok(tk.length >= 3 && tk.every((r) => /^🏅 #\d+ of \d+ general tracks in .+, by 5-year return$/.test(r)) && peerCalls >= 1 && (await page.locator('#tkBody .tkl li').count()) >= 3, 'Better track finder: each track ranked among its peers, with the best alternatives: ' + tk[0]);
  ok((await page.$$eval('#tkBody .tkc .tkamt', (e) => e.map((x) => x.textContent!))).every((v) => /^₪[\d,]+( · \d+%)?$/.test(v.replace(/[\u2066\u2069]/g, ''))), 'each finder card shows the amount in that track');
  const tkP = await page.$$eval('#tkBody .tkc', (c) => c.map((x) => x.className));
  ok(tkP[0].includes('q3') || tkP[0].includes('q2'), 'weakest first: ' + tkP.join(' | '));
  await page.click('#tFind summary h2');
  // ➕ Where to put new money: the same amount in each fund, after deposit fee and tax.
  await page.click('#tPlace summary h2');
  await page.fill('#tnAmt', '10000'); await page.fill('#tnYrs', '10');
  const tnKeep = await page.$$eval('#tnRes tbody tr td:last-child bdi', (r) => r.map((x) => Number(x.textContent!.replace(/[^\d]/g, ''))).filter((v, i) => i % 2 === 0));
  ok(/^🏆 Best: .+\. Put in ₪10,000, and after 10 years you’d keep ₪[\d,]+/.test(await txt('#tnRes .tnwin')) && (await page.locator('#tnRes tbody tr').count()) >= 3 && !/(Checking|Intel)/.test(await txt('#tnRes')), 'Where to put new money: ranked by what you keep, no cash or stock grants: ' + (await txt('#tnRes .tnwin')));
  ok(!(await page.$$eval('#tnRes tbody tr', (r) => r.map((x) => x.textContent!))).some((r) => /Study/.test(r)), 'study funds are left out of Where to put new money');
  const tnBox = await page.$$eval('#tnAmt, #tnHow button', (e) => e.map((x) => x.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom]));
  ok(tnBox.every((a, i) => tnBox.every((b, j) => i >= j || a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1])), 'the amount box and the Once / Every month buttons don’t overlap');
  await page.click('#tnHow [data-h=monthly]');
  ok(/Put in ₪1,200,000/.test(await txt('#tnRes .tnwin')), 'every month: ₪10,000 × 12 × 10 years paid in');
  const g1 = await page.$$eval('#tnGoal option', (o) => o.map((x) => (x as HTMLOptionElement).value).filter(Boolean));
  if (g1.length) {
    await page.selectOption('#tnGoal', g1[0]);
    ok((await page.inputValue('#tnYrs')) === String(Math.max(1, Math.round(+g1[0] / 12))), 'picking a goal sets the years to when it is due');
  }
  ok(await page.$eval('#tnRes table', (tb) => tb.scrollWidth <= tb.parentElement!.clientWidth + 1), 'the new-money table fits the screen');
  await page.click('#tPlace summary h2');
  // Fees vs return: a teaser panel in the tools window; the calculator opens full screen on top.
  await page.evaluate(() => ((document.getElementById('tFee') as HTMLDetailsElement).open = true));
  ok(/^💸 Your fees run from .+ to .+\.$/.test(await txt('#fcTeaser')), 'the Fees vs return panel names your cheapest and priciest fee: ' + (await txt('#fcTeaser')));
  await page.click('#fcOpen');
  const fcBox = await page.locator('#fcDlg').boundingBox();
  ok((await page.$eval('#fcDlg', (d) => (d as HTMLDialogElement).open)) && !!fcBox && fcBox.width >= 380 && fcBox.height >= 600, 'the button opens the calculator full screen: ' + JSON.stringify(fcBox));
  const fcOpts = await page.$$eval('#fcA option', (e) => e.map((x) => x.textContent));
  ok(fcOpts.length >= 3 && fcOpts.at(-1) === 'My own numbers' && !fcOpts.some((o) => /Checking/.test(o!)), 'Fees vs return lists the holdings and pension funds (not cash): ' + fcOpts.join(' | '));
  ok(/^Best 5-year return: (🏛️|✏️|⚪)/.test(await txt('#fcSrcA')), 'Fees vs return shows where A’s return comes from: ' + (await txt('#fcSrcA')));
  ok((await page.inputValue('#fcFA')) !== '' && parseFloat(await page.inputValue('#fcFA')) <= parseFloat(await page.inputValue('#fcFB')) && Number(await page.inputValue('#fcAmt')) > 0, 'it starts with the cheapest holding as A and the priciest as B, with A’s amount');
  await page.fill('#fcRA', '8'); await page.fill('#fcFA', '0.2'); await page.fill('#fcRB', '8.5'); await page.fill('#fcFB', '1'); await page.fill('#fcAmt', '100000'); await page.fill('#fcDep', '0'); await page.fill('#fcYrs', '20');
  ok((await txt('#fcRule')).includes('more than 8.8% a year before fees') && /^B( · .+)? isn’t worth its extra fee$/.test(await txt('#fcVerdict')) && (await txt('#fcEmo')) === '❌' && (await page.locator('#fcC1 svg path').count()) >= 3 && (await page.locator('#fcC2 svg circle').count()) === 1 && (await page.locator('#fcTbl tbody tr').count()) === 5, 'editing the numbers gives the break-even, the verdict, both charts and the cost table: ' + (await txt('#fcVerdict')));
  ok((await txt('#fcMeter')).includes('Needs 8.8%') && (await txt('#fcMeter')).includes('short by 0.3%') && (await page.locator('#fcTbl tr.me').count()) === 1, 'the meter shows what B needs and how far short it is, and the table marks your fee gap: ' + (await txt('#fcMeter')));
  ok(/A ₪[\d,]+.*B ₪[\d,]+/.test(await txt('#fcPaid')), 'fees paid over the years, for A and B: ' + (await txt('#fcPaid')));
  ok((await page.$eval('#fcA', (e) => (e as HTMLSelectElement).value)) !== 'custom', 'the picked holding stays selected while its numbers are edited');
  await page.click('#fcTryBE');
  ok((await page.inputValue('#fcRB')) === '8.8' && (await txt('#fcEmo')) === '🤝', '🎯 "Exactly break even" sets B to the break-even return: a tie');
  await page.click('#fcTryTie');
  ok((await page.inputValue('#fcRB')) === '8' && (await txt('#fcVerdict')).includes('isn’t worth'), '🤝 "Same return before fees" shows the pure cost of the fee');
  await page.click('#fcSwap');
  ok((await page.inputValue('#fcFA')) === '1' && (await page.inputValue('#fcFB')) === '0.2' && /^A( · .+)? isn’t worth/.test(await txt('#fcVerdict')), 'swap A and B: the verdict follows the pricier side: ' + (await txt('#fcVerdict')));
  await page.$eval('#fcYrsR', (e: HTMLInputElement) => { e.value = '30'; e.dispatchEvent(new Event('input')); });
  ok((await page.inputValue('#fcYrs')) === '30' && (await txt('#fcTAk')) === 'A after 30 years', 'the years slider updates the years');
  await page.screenshot({ path: OUT + '/fee-check.png' });
  await page.click('#fcX');
  ok(!(await page.$eval('#fcDlg', (d) => (d as HTMLDialogElement).open)) && (await page.$eval('#toolsDlg', (d) => (d as HTMLDialogElement).open)), 'Close closes the calculator, back in the tools window');
  await page.click('#toolsDlg .hq[data-help=tfees]');
  ok((await page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open)) && (await txt('#dlgB')).length > 40, '🤔 help works inside the tools window');
  await page.click('#dlgX');
  await page.click('#toolsX');
  ok(!(await page.$eval('#toolsDlg', (d) => (d as HTMLDialogElement).open)), 'Close closes the tools window');
  for (const key of keys) {
    const before = await page.$eval(`.hq[data-help=${key}]`, (b) => (b.closest('details') as HTMLDetailsElement).open);
    await page.click(`.hq[data-help=${key}]`);
    const okHelp = (await page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open)) && (await txt('#dlgB')).length > 40;
    await page.click('#dlgX');
    const after = await page.$eval(`.hq[data-help=${key}]`, (b) => (b.closest('details') as HTMLDetailsElement).open);
    if (!okHelp || before !== after) fail(`🤔 for ${key}: help=${okHelp}, panel toggled=${before !== after}`);
  }
  ok(true, '🤔 opens a short explanation for each panel and does not open or close the panel');
  const ring = await page.evaluate(() => {
    const a = document.activeElement as HTMLElement;
    const sum = a.closest('summary') ?? a;
    return { outline: getComputedStyle(a).outlineStyle, sumOutline: getComputedStyle(sum).outlineStyle, fv: a.matches(':focus-visible') };
  });
  ok((ring.outline === 'none' && ring.sumOutline === 'none') || ring.fv, 'no blue focus frame around the panel after closing a 🤔 explanation: ' + JSON.stringify(ring));
  ok((await txt('.hint')).includes('Tap 🤔 for a short explanation'), 'a tip line explains the 🤔 buttons');
  ok((await txt('#hsK')) === 'Today', 'Holdings header says "Today"');
  await page.click('.hq[data-help=ret]');
  ok((await txt('#dlgB')).includes('Default age: 60'), 'the retirement help mentions the default age of 60');
  await page.click('#dlgX');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: OUT + '/layout-top.png' });

  // 3. What-ifs.
  const before = await txt('#fm');
  await page.selectOption('#sc', 'pes');
  await page.waitForFunction((b) => document.getElementById('fm')!.textContent!.replace(/[⁦⁩]/g, '') !== b, before);
  ok(true, 'scenario change recomputes free money: ' + before + ' -> ' + (await txt('#fm')));
  await page.selectOption('#sc', 'mod');
  await page.$eval('#tm', (e: HTMLInputElement) => { e.value = '60'; e.dispatchEvent(new Event('input')); });
  ok((await txt('#th')).startsWith('Status in'), 'slider shows status for the chosen month: ' + (await txt('#th')));

  // 4. The three writes, only from save buttons.
  ok(writes.length === 0, 'nothing written before a save button');
  await page.click('#gs');
  await page.fill('#gn', 'Boat');
  await page.fill('#ga', '50000');
  await page.fill('#gy', '2030');
  await page.selectOption('#gmo', '4');
  await page.click('#gb');
  await page.click('#sv');
  await page.waitForFunction(() => document.getElementById('gm')!.textContent!.includes('Saved'));
  const ap = writes.find((w) => w.url.endsWith(':append'));
  ok(ap && JSON.stringify((ap.body as { values: unknown[][] }).values[0]) === JSON.stringify(['G8', 'Boat', 50000, 2030, 4, 8, 'Added in app', 1, '', '', '']), 'goal appended in the Goals column order');
  await page.click('summary:has(h2[data-t=assum])');
  await page.fill('#rd', '130000');
  await page.click('#rb');
  await page.waitForFunction(() => document.getElementById('gm')!.textContent!.includes('Rainy'));
  ok(writes.some((w) => w.url.includes("'Goals'!C2") && JSON.stringify(w.body).includes('130000')), 'rainy day fund written to Goals!C2');
  await page.evaluate(() => ((document.getElementById('pRet') as HTMLDetailsElement).open = true));
  await page.fill('#ra', '57');
  await page.click('#rb2');
  await page.waitForFunction(() => document.getElementById('gm')!.textContent!.includes('Retirement'));
  ok(writes.some((w) => w.url.includes("'Settings'!B17") && JSON.stringify(w.body).includes('57')), 'retirement age written to Settings!B17');
  ok(writes.length === 4, 'exactly 4 writes so far (' + writes.length + ')');

  // 4b. Goals review: walk through every goal, change one, remove one, add one; write only when asked.
  const wr0 = writes.length;
  await page.click('#grv');
  const sub = () => txt('#dlgB .dsub');
  ok((await txt('#dlgT')) === 'Review goals' && /^Goal 1 of \d+$/.test(await sub()), 'goals review opens on the first goal: ' + (await sub()));
  const nGoals = Number((await sub()).match(/of (\d+)/)![1]);
  await page.fill('#rv_a', '123456');
  await page.fill('#rv_h', 'יעד ראשון');
  await page.fill('#rv_d', 'A test description');
  await page.click('#rvNext');
  ok((await sub()) === 'Goal 2 of ' + nGoals, 'Next shows the next goal, one at a time');
  await page.click('#rvBack');
  ok((await page.inputValue('#rv_a')) === '123456' && (await page.inputValue('#rv_h')) === 'יעד ראשון', 'Back keeps what was typed');
  await page.click('#rvNext');
  await page.click('#rvRm');
  ok((await txt('#dlgB')).includes('will be removed') && (await page.isDisabled('#rv_n')), 'a goal can be marked for removal');
  await page.click('#rvSkip');
  ok((await sub()) === 'Add a new goal?', 'Skip to new goals jumps straight to the add step');
  await page.click('#rvBack');
  ok((await sub()) === 'Goal ' + nGoals + ' of ' + nGoals, 'Back from the add step goes to the last goal');
  await page.click('#rvNext');
  ok((await sub()) === 'Add a new goal?', 'after the last goal, it offers to add a new one');
  await page.fill('#rvn_n', 'Piano');
  await page.fill('#rvn_a', '20000');
  await page.fill('#rvn_y', '2029');
  await page.click('#rvAdd');
  ok((await txt('#dlgB')).includes('Added: Piano'), 'a new goal is added (and the form is ready for another)');
  await page.click('#rvNext');
  const sum = await txt('#dlgB');
  ok(sum.includes('Changed (1)') && sum.includes('Removed (1)') && sum.includes('New (1)') && sum.includes('Write these changes to your sheet?') && sum.includes('name_he, description'), 'summary lists the changes and asks before writing: ' + sum.replace(/\s+/g, ' ').slice(0, 200));
  ok(writes.length === wr0, 'nothing written before "Write to sheet"');
  await page.click('#rvWrite');
  await page.waitForFunction(() => document.getElementById('gm')!.textContent!.includes('Goals saved'));
  const rw = writes.slice(wr0);
  const rd = rw.filter((w) => w.url.endsWith('/values:batchUpdate')).flatMap((w) => (w.body as { data: { range: string; values: unknown[][] }[] }).data);
  const rap = rw.find((w) => w.url.endsWith(':append'))?.body as { values: unknown[][] } | undefined;
  ok(rd.some((x) => x.range === "'Goals'!L1" && x.values[0][0] === 'name_he') && rd.some((x) => x.range === "'Goals'!M1" && x.values[0][0] === 'description'), 'missing columns are added to the Goals header');
  ok(rd.some((x) => /^'Goals'!C\d+$/.test(x.range) && x.values[0][0] === 123456) && rd.some((x) => /^'Goals'!L\d+$/.test(x.range) && x.values[0][0] === 'יעד ראשון'), 'changed cells written in place');
  ok(rd.filter((x) => x.values[0][0] === '').length >= 3, 'the removed goal row is cleared');
  ok(!!rap && rap.values.length === 1 && rap.values[0][1] === 'Piano' && rap.values[0][2] === 20000 && rap.values[0].length === 13, 'the new goal is appended in the extended column order: ' + JSON.stringify(rap?.values));
  ok(!(await page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open)), 'the review closes after saving');

  // 4c. Delta report import: read the PDF on the device, propose, write only what stays ticked.
  const wd0 = writes.length;
  await page.evaluate(() => ((document.getElementById('pHold') as HTMLDetailsElement).open = true));
  ok(await page.isVisible('#dlImp'), 'Holdings has an "Import Delta report" button');
  ok(await page.evaluate(() => { const b = document.getElementById('dlImp')!; return b.parentElement!.id === 'pHold' && b.previousElementSibling!.tagName === 'SUMMARY'; }), 'the import button is at the top of the Holdings panel');
  // Two reports at once (e.g. one per family member): here the same one twice, so each fund must appear once.
  const fakePdf = new URL('../fixtures/delta-fake.pdf', import.meta.url).pathname;
  await page.setInputFiles('#dlFile', [fakePdf, fakePdf]);
  await page.waitForSelector('#dlgB .dlrow', { timeout: 20000 });
  const dsum = await txt('#dlgB .dlsumh');
  const tiles = await page.$$eval('#dlgB .dltile', (e) => e.map((x) => x.textContent!.replace(/\s+/g, '')));
  ok(/^📄 2 reports · figures as of Oct 2026/.test(dsum) && tiles.join('|') === '2Toupdate|0Uptodate|' + ((holdingsRows.length - 2) + (pensionX.length - 2)) + 'Nodata|2Notinyoursheet', 'both reports are read together; the summary counts every holding: ' + dsum + ' / ' + tiles.join('|'));
  const cardsN = await page.locator('#dlgB .dlcard').count();
  ok(cardsN === holdingsRows.length - 1 + pensionX.length - 1 + 2, 'every holding and pension fund has a card, plus the two funds not in the sheet: ' + cardsN);
  ok((await page.locator('#dlgB .dlcard.c-none', { hasText: 'Study A' }).textContent())!.includes('No account number in your sheet'), 'a holding with no data says why');
  const rowsTxt = await page.$$eval('#dlgB .dlrow', (e) => e.map((x) => x.textContent!.replace(/[\s\u2066-\u2069]/g, '')));
  ok(rowsTxt.includes('Balance₪320,000→₪38,302−₪281,698(−88.0%)') && rowsTxt.includes('Tracks(fundnumbers)1111→15256') && rowsTxt.includes('Balance₪600,000→₪763,413+₪163,413(+27.2%)') && rowsTxt.includes('Lastupdatedempty→31Oct2026') && rowsTxt.includes('Feefrombalance0.2%→0.1%−0.1pts'), 'changes show old → new with the difference: ' + rowsTxt.join(' | '));
  ok((await page.locator('#dlgB .dlcard.c-upd', { hasText: 'Invest B' }).locator('.dlfacts').textContent())!.includes('since January +14.1%'), 'each matched holding shows what the report says (return since January, deposits, stocks)');
  ok((await txt('#dlSecNew')).startsWith('In the report, not in your sheet (2)') && (await txt('#dlgB')).includes('570-911-400001-0'), 'funds in the report but not in the sheet are listed');
  ok(writes.length === wd0, 'nothing written before "Write"');
  await page.locator('#dlgB').evaluate((e) => (e.closest('dialog')!.scrollTop = 0));
  await page.screenshot({ path: OUT + '/delta-review-top.png' });
  await page.locator('#dlg').evaluate((d) => (d.scrollTop = d.scrollHeight));
  await page.screenshot({ path: OUT + '/delta-review-end.png' });
  await page.locator('#dlg').evaluate((d) => (d.scrollTop = 0));
  await page.locator('#dlg').screenshot({ path: OUT + '/delta-review.png' });
  // Untick the pension's track change, keep the rest.
  await page.locator('#dlgB .dlrow', { hasText: '15263 · 63%' }).locator('input').uncheck();
  const nSel = await page.$$eval('#dlgB [data-dl]', (e) => e.filter((x) => (x as HTMLInputElement).checked).length);
  ok((await txt('#dlWrite')) === `Write ${nSel} changes`, 'the write button counts the ticked changes: ' + (await txt('#dlWrite')));
  await page.click('#dlWrite');
  await page.waitForFunction(() => document.getElementById('dlgB')!.textContent!.includes('Written to your sheet'));
  const dd = writes.slice(wd0).filter((w) => w.url.endsWith('/values:batchUpdate')).flatMap((w) => (w.body as { data: { range: string; values: unknown[][] }[] }).data);
  const hc = (k: string) => String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf(k));
  const pc = (k: string) => String.fromCharCode(65 + (pensionX[0] as string[]).indexOf(k));
  ok(dd.some((x) => x.range === `'Holdings'!${hc('current_amount')}3` && x.values[0][0] === 38302) && dd.some((x) => x.range === `'Pension'!${pc('current_amount_ILS')}2` && x.values[0][0] === 763413), 'ticked changes are written to their cells: ' + dd.map((x) => x.range + '=' + x.values[0][0]).join(', '));
  ok(!dd.some((x) => x.range === `'Pension'!${pc('fund_number')}2`) && dd.length === nSel, 'an unticked change is not written, and nothing else is');
  ok((await txt('#dlgB')).startsWith('Written to your sheet: ' + nSel + ' changes.'), 'when done, it says what was written');
  await page.click('#dlClose');

  // 5. Hebrew: everything works, including adding a (recurring) goal and saving it.
  await page.click('#lb');
  ok((await page.getAttribute('html', 'dir')) === 'rtl', 'Hebrew switches to right-to-left');
  ok(await page.isVisible('#app'), 'switching language keeps you on the main screen');
  ok(!(await page.isDisabled('#gb')) && !(await page.isDisabled('#rb')) && !(await page.isDisabled('#rb2')), 'adding and saving work in Hebrew');
  ok((await txt('#goals')).includes('החתונה של Alex'), 'goal names translated (unknown name kept)');
  await page.fill('#gn', 'טיול שנתי');
  await page.fill('#ga', '10000');
  await page.fill('#gy', '2028');
  await page.fill('#grp', '2');
  await page.fill('#gru', '2034');
  await page.click('#gb');
  await page.click('#sv');
  await page.waitForFunction(() => document.getElementById('gm')!.textContent!.includes('נשמר'));
  const ap2 = writes.filter((w) => w.url.endsWith(':append')).at(-1);
  ok(ap2 && JSON.stringify((ap2.body as { values: unknown[][] }).values[0]) === JSON.stringify(['G8', 'טיול שנתי', 10000, 2028, 1, 8, 'Added in app', 1, '', 2, 2034]), 'Hebrew recurring goal saved with its repeat columns: ' + JSON.stringify((ap2?.body as { values: unknown })?.values));
  // Language audit: open everything, including popups, and look for any English string that has a Hebrew version.
  const englishLeft = async () => {
    const shown = await page.evaluate(() => {
      document.querySelectorAll('details').forEach((d) => (d.open = true));
      return document.body.innerText;
    });
    const out: string[] = [];
    for (const [k, en] of Object.entries(T.en)) {
      if (k === 'ty' || typeof en !== 'string') continue;
      const he = (T.he as Record<string, unknown>)[k];
      if (he === en) continue;
      if (/\{\w+\}/.test(shown)) out.push('unfilled placeholder on screen');
      for (const frag of en.split(/\{\w+\}/)) if (frag.trim().length >= 12 && shown.includes(frag.trim())) out.push(`${k}: "${frag.trim()}"`);
    }
    return out;
  };
  let untranslated = await englishLeft();
  ok((await txt('#goals')).includes('חופשה משפחתית'), 'goal phrases translated in the right word order');
  ok(decodeURIComponent((await feedbackHref())!).includes('משוב על תכנון פיננסי'), 'feedback email subject follows the language');
  for (const sel of ['#aboutBtn', '#inflHelp', '.hq[data-help=ret]', '.hq[data-help=today]', '.hq[data-help=goals]', '#hl .g:has-text("Broker C")', '#lnl .g:has-text("Car loan")', '#goals .g:has-text("חופשה משפחתית")', '#goals .g:has-text("פרישה מוקדמת")', '#hl .g:has-text("Pension 1")']) {
    await page.click(sel);
    untranslated = untranslated.concat(await englishLeft());
    await page.click('#dlgX');
  }
  ok(untranslated.length === 0, 'Hebrew audit: no English text left on screen or in popups' + (untranslated.length ? ': ' + [...new Set(untranslated)].join(' | ') : ''));
  await page.screenshot({ path: OUT + '/app-he.png', fullPage: true });
  await page.click('#lb');
  ok(/On track|Short/.test(await txt('#goals .g[data-gd]:has-text("Early retirement")')), 'retirement row keeps its status after a cached re-render');

  // 5b. Detail popups.
  const dlgOpen = () => page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open);
  await page.$eval('#tm', (e: HTMLInputElement) => { e.value = '0'; e.dispatchEvent(new Event('input')); });
  await page.evaluate(() => ((document.getElementById('hs')!.parentElement as HTMLDetailsElement).open = true));
  await page.click('#hl .g:has-text("Broker C")');
  ok(await dlgOpen(), 'tapping a holding opens its details');
  ok((await txt('#dlgT')) === 'Broker C' && /USD.*60,000 at 3\.700/.test(await txt('#dlgB')), 'holding popup shows the sheet amount in USD and the rate');
  const effRow = (await txt('#dlgB')).match(/Return used \(Moderate, after your fee\)[^=]*= [\d.]+%/)?.[0] ?? '';
  ok(/× 0\.75 − [\d.]+% = 7\.5%$/.test(effRow), 'holding popup shows the scenario return with its working: ' + effRow);
  const dB = await txt('#dlgB');
  ok(dB.includes('Total deposited (2)') && /40,000 USD/.test(dB) && dB.includes('Yearly return so far'), 'holding popup lists its deposits (serial and ISO dates), the total and the return so far');
  await page.screenshot({ path: OUT + '/popup-holding.png' });
  await page.click('#dpS');
  ok((await txt('#dpM')) === 'Enter a date and an amount.', 'add deposit needs an amount');
  const nw = writes.length;
  await page.fill('#dpA', '1000');
  await page.fill('#dpN', 'test');
  await page.click('#dpS');
  await page.waitForFunction(() => document.getElementById('dpM')?.textContent === 'Deposit saved to the Deposits tab.');
  const dw = writes.slice(nw);
  const dRow = (dw.find((w) => w.url.includes("'Deposits'") && w.url.endsWith(':append'))?.body as { values: unknown[][] } | undefined)?.values[0];
  ok(dRow && /^\["D3","H3","\d{4}-\d{2}-\d{2}",1000,"USD","test","Broker C"\]$/.test(JSON.stringify(dRow)), 'deposit appended in the Deposits column order: ' + JSON.stringify(dRow));
  const hcol = String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf('current_amount'));
  const dcol = String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf('deposited_amount'));
  const dpw = dw.find((w) => w.method === 'PUT' && w.url.includes("'Holdings'!" + dcol + '4'));
  ok(dpw && JSON.stringify((dpw.body as { values: unknown[][] }).values) === '[[41000]]', 'a typed deposited_amount gets the deposit added: ' + dpw?.url);
  const vw = dw.find((w) => w.method === 'PUT' && w.url.includes("'Holdings'!" + hcol));
  ok(vw && vw.url.includes(hcol + '4') && JSON.stringify((vw.body as { values: unknown[][] }).values) === '[[61000]]', 'and the holding value goes up by the deposit: ' + vw?.url);
  ok((await dlgOpen()) && (await txt('#dlgT')) === 'Broker C', 'the popup stays open after saving');
  await page.click('#dlgX');
  const grps = await page.$$eval('#hl .hgrp span:first-child', (e) => e.map((x) => x.textContent));
  ok(JSON.stringify(grps.slice(0, 5)) === JSON.stringify(['Study funds (1)', 'Funds and savings (2)', 'Trading accounts (2)', 'Bank (1)', 'Intel stocks (2)']) && grps[5]?.startsWith('Pension'), 'holdings are split into groups: ' + grps.join(', '));
  ok(await page.$eval('#hl details.hgd[data-g=bank]', (d) => !!d.querySelector('.g') && d.querySelector('.g')!.textContent!.includes('Checking')), 'rows sit under their group');
  ok(govCalls - peerCalls === 3, 'official data: one request per database (Gemel-Net, Bituach-Net, Pensia-Net): ' + (govCalls - peerCalls));
  ok((await txt('#hl .g:has-text("Invest B")')).includes('5y avg 9.4% (official)'), 'a holding with a fund number uses the official 5-year average: ' + (await txt('#hl .g:has-text("Invest B") .lbl')));
  const bankG = '#hl details.hgd[data-g=bank]';
  await page.click(bankG + ' > summary');
  ok(!(await page.isVisible('#hl .g:has-text("Checking")')) && (await txt(bankG + ' > summary')).startsWith('Bank (1)'), 'a holding group collapses, its header (count and total) stays');
  await page.$eval('#tm', (e: HTMLInputElement) => { e.value = '1'; e.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(400);
  ok(!(await page.$eval(bankG, (d) => (d as HTMLDetailsElement).open)) && (await page.$eval('#hl details.hgd[data-g=fund]', (d) => (d as HTMLDetailsElement).open)), 'open and closed groups are kept when the panel redraws');
  await page.$eval('#tm', (e: HTMLInputElement) => { e.value = '0'; e.dispatchEvent(new Event('input')); });
  await page.click(bankG + ' > summary');
  ok(await page.isVisible('#hl .g:has-text("Checking")'), 'and opens again');
  const cols = () => page.$$eval('#ofc svg', (s) => [...s[0].querySelectorAll('text')].map((x) => x.textContent!.replace(/^(.+?)\1$/, '$1')).join('|'));
  ok((await page.locator('#ofc svg .ofc-col').count()) === 2 && (await cols()) === '10.5|Savings D|9.4|INV-B', 'official returns: one column chart, 5 years first, best first, short labels (short_name, else the holding name): ' + (await cols()));
  await page.click('#ofc [data-ofp=ytd]');
  ok((await page.locator('#ofc svg .ofc-col').count()) === 2 && (await page.getAttribute('#ofc [data-ofp=ytd]', 'aria-pressed')) === 'true' && (await cols()).startsWith('6.5|'), 'the period selector switches the chart to since January: ' + (await cols()));
  await page.click('#ofc [data-ofp=avg5]');
  ok((await page.locator('#ofc svg .ofc-col rect[rx]').evaluateAll((r) => new Set(r.map((x) => x.getAttribute('class'))).size)) === 2 && (await txt('#ofc .leg')) === 'Vendor 2Vendor 4' && (await page.$eval('#ofc .leg .sw', (e) => e.getBoundingClientRect().width)) >= 8, 'columns are coloured by vendor, with a legend: ' + (await txt('#ofc .leg')));
  ok(await page.evaluate(() => { const el = document.getElementById('inflBar')!; const b = document.getElementById('infl')!.getBoundingClientRect(), q = document.getElementById('inflHelp')!.getBoundingClientRect(); return el.classList.contains('warn') || Math.abs(b.top + b.height / 2 - (q.top + q.height / 2)) < 3; }), 'inflation on: Turn off and 🤔 sit on one line');
  await page.click('#ofc [data-oh=H2] .ofhit');
  ok((await txt('#hl .g.hsel b')) === 'Invest B' && (await page.locator('#ofc .ofc-col.dim').count()) === 1 && (await txt('#ofc .ofsel')).startsWith('INV-B · Invest B · Investment fund'), 'tapping a column highlights its holding in the list and names it under the chart');
  await page.locator('#pHold').screenshot({ path: OUT + '/ofc-selected.png' });
  await page.click('#ofc [data-ofgo]');
  await page.click('#ofc [data-oh=H2] .ofhit');
  ok((await page.locator('#hl .g.hsel').count()) === 0 && (await page.locator('#ofc .ofc-col.dim').count()) === 0, 'tapping it again clears the highlight');
  ok(/to Oct 2026/.test(await txt('#ofc')), 'the chart says which month the data is from');
  await page.locator('#pHold').screenshot({ path: OUT + '/holdings-official.png' });
  await page.click('#hl .g:has-text("Invest B")');
  const ob = await txt('#dlgB');
  ok(ob.includes('Official data (Gemel-Net)') && ob.includes('5-year yearly average9.4%') && ob.includes('In stocks48%') && ob.includes('else your estimate (8%)') && ob.includes('Best 5-year return'), 'popup shows the official figures and the sheet return');
  await page.click('#dlgX');
  await page.click('#hl .g:has-text("Savings D")');
  const sb = await txt('#dlgB');
  ok(sb.includes('Official data (Bituach-Net)') && sb.includes('25% of this holding') && sb.includes('Mock fund 33 · 75% of this holding · Gemel-Net') && sb.includes('Return used: 10.5%'), 'funds weighted by their share; a policy track missing from Bituach-Net is found in Gemel-Net (25% × 12 + 75% × 10 = 10.5%): ' + sb.match(/Return used: [\d.]+%/)?.[0]);
  await page.click('#dlgX');
  // Edit, add and remove holdings from the app.
  const bu = (from: number) => writes.slice(from).filter((w) => w.url.endsWith('/values:batchUpdate')).flatMap((w) => (w.body as { data: { range: string; values: unknown[][] }[] }).data);
  const cur = String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf('current_amount'));
  await page.click('#hl .g:has-text("Broker C")');
  await page.click('#hEdit');
  await page.waitForSelector('#hfSave');
  ok((await page.inputValue('#hf_name')) === 'Broker C' && (await page.inputValue('#hf_current_amount')) === '60000' && (await page.isDisabled('#hf_deposited_amount')), 'edit form: filled from the sheet; a formula cell is locked');
  await page.screenshot({ path: OUT + '/edit-holding.png' });
  let w0 = writes.length;
  await page.fill('#hf_current_amount', '62000');
  await page.click('#hfSave');
  await page.waitForFunction(() => document.querySelector('#dlgB .dnote.ok')?.textContent === 'Saved to the Holdings tab.');
  let d = bu(w0);
  ok(d.some((x) => x.range === `'Holdings'!${cur}4` && x.values[0][0] === 62000) && !d.some((x) => x.range === `'Holdings'!${depCol}4`), 'saving writes the changed fields, never the formula cell');
  ok((await txt('#dlgT')) === 'Broker C', 'and reopens the holding');
  await page.click('#dlgX');
  await page.click('#hAdd');
  await page.waitForSelector('#hfSave');
  await page.click('#hfSave');
  ok((await txt('#hfMsg')) === 'Fill in: Name.', 'a new holding needs a name');
  await page.fill('#hf_name', 'New fund');
  await page.fill('#hf_current_amount', '5000');
  w0 = writes.length;
  await page.click('#hfSave');
  await page.waitForFunction(() => !(document.getElementById('dlg') as HTMLDialogElement).open || /Saved|Holdings/.test(document.getElementById('hfMsg')?.textContent ?? ''));
  d = bu(w0);
  const at = (c: string) => d.find((x) => x.range === `'Holdings'!${c}`)?.values[0][0];
  const taxCol = String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf('tax_type'));
  ok(at('A10') === 'H9' && at('B10') === 'New fund' && at(cur + '10') === 5000 && at(taxCol + '10') === 'capital_gain', 'adding writes the next free row with the next id and a default tax: ' + JSON.stringify(d.map((x) => x.range + '=' + x.values[0][0])));
  await page.click('#hl .g:has-text("Old account")');
  await page.click('#hEdit');
  await page.waitForSelector('#hfRemove');
  w0 = writes.length;
  await page.click('#hfRemove');
  await page.waitForFunction(() => !(document.getElementById('dlg') as HTMLDialogElement).open);
  d = bu(w0);
  ok(d.length > 3 && d.every((x) => x.range.endsWith('9') && x.values[0][0] === ''), 'removing clears that row\'s typed cells only');
  await page.click('#hl .g:has-text("Study A")');
  ok((await page.locator('#dpS, #bvS, #grS').count()) === 0, 'study fund popup has no deposit, balance or grant form');
  await page.click('#dlgX');
  await page.click('#hl .g:has-text("Checking")');
  ok((await page.inputValue('#bvA')) === '80000' && (await page.locator('#dpS').count()) === 0, 'bank popup offers a balance update (no deposits), prefilled');
  let n0 = writes.length;
  await page.fill('#bvA', '85000');
  await page.click('#bvS');
  await page.waitForFunction(() => document.getElementById('bvM')?.textContent === 'Balance saved to the Holdings tab.');
  const bw = writes.slice(n0).find((w) => w.method === 'PUT');
  ok(bw && bw.url.includes("'Holdings'!" + hcol + '6') && JSON.stringify((bw.body as { values: unknown[][] }).values) === '[[85000]]', 'bank balance written to current_amount: ' + bw?.url);
  await page.click('#dlgX');
  await page.click('#hl .g:has-text("Intel vested")');
  ok((await page.locator('#grS').count()) === 1 && (await txt('#dlgB')).includes('“Intel unvested”'), 'stocks popup offers a grant, added to the unvested holding');
  n0 = writes.length;
  await page.fill('#grN', '120');
  await page.click('#grS');
  await page.waitForFunction(() => document.getElementById('grM')?.textContent === 'Grant saved to the Grants tab.');
  const gw = writes.slice(n0);
  const gRow = (gw.find((w) => w.url.includes("'Grants'") && w.url.endsWith(':append'))?.body as { values: unknown[][] } | undefined)?.values[0];
  ok(gRow && /^\["GR1","H7","\d{4}-\d{2}-\d{2}",120,""\]$/.test(JSON.stringify(gRow)), 'grant appended in the Grants column order: ' + JSON.stringify(gRow));
  const qcol = String.fromCharCode(65 + (holdingsRows[0] as string[]).indexOf('quantity'));
  const qw = gw.find((w) => w.method === 'PUT');
  ok(qw && qw.url.includes("'Holdings'!" + qcol + '8') && JSON.stringify((qw.body as { values: unknown[][] }).values) === '[[120]]', 'and the shares are added to the unvested quantity: ' + qw?.url);
  await page.mouse.click(5, 5);
  ok(!(await dlgOpen()), 'tapping outside closes the popup');
  const penPill = await page.$eval('#hl .g[data-pf]:has(b:text-is("Pension 1")) .rp', (e) => e.className + ' ' + e.textContent).catch(() => 'none');
  ok(/^rp (up|down)( strong)? off [+−]\d+\.\d% · (5y avg|3y avg|since Jan)$/.test(penPill), 'pension funds show their official figure as a pill: ' + penPill);
  await page.click('#hl .g:has-text("Pension 1")');
  ok((await txt('#dlgB')).includes('At pension age (67)'), 'pension fund popup shows the pension-age projection');
  const pb = await txt('#dlgB');
  ok(pb.includes('Official data (Pensia-Net)') && pb.includes('Mock fund 44 · 50% of this holding') && pb.includes('not found in Pensia-Net') && /Yearly return\u2066?7\.5% \(official 5y\) × 50% \+ 5% \(estimate\) × 50% = 6\.25%/.test(pb), 'pension fund: official Pensia-Net data, weighted, with its working: ' + pb.match(/Yearly return[^=]*= [\d.]+%/)?.[0]);
  ok(pb.includes('Expected yearly costnot known yet (?)') && pb.includes('fund 1 (50%)0.3%') && pb.includes('fund 2 (50%)?'), 'expected yearly cost per fund, "?" shown as not known');
  await page.click('#dlgX');
  await page.click('#goals .g:has-text("Car")');
  ok((await txt('#dlgB')).includes('Due1 June 2028'), 'goal popup shows the due date on the 1st: ' + (await txt('#dlgB')).match(/Due[^A-Z]*\d{4}/)?.[0]);
  await page.screenshot({ path: OUT + '/popup-goal.png' });
  await page.click('#dlgX');
  await page.click('#goals .g:has-text("Early retirement")');
  // The Hebrew save reloaded the sheet (the mock keeps no writes), so retirement age is the sheet's 55 again.
  ok(/Starts.*Jan.*2035/.test(await txt('#dlgB')) && (await txt('#dlgB')).includes('Monthly allowance'), 'retirement popup shows start and allowance');
  await page.click('#dlgX');
  ok(await page.isVisible('#lnCard') && (await txt('#lnS')) === 'Loans (2)', 'loans have their own panel');
  ok(await page.evaluate(() => !document.querySelector('#hl [data-ln]')), 'loans are no longer mixed into Holdings');
  await page.evaluate(() => ((document.getElementById('lnCard') as HTMLDetailsElement).open = true));
  ok(/1,500\/month · paid off/.test(await txt('#lnl .g:has-text("Car loan")')) && /repay Sept? 2029/.test(await txt('#lnl .g:has-text("Loan from parents")')), 'loan rows show the plan: ' + (await txt('#lnl .g:has-text("Car loan") .lbl:nth-of-type(2)')));
  ok(/^−₪[\d,]+$/.test(await txt('#lnTot')), 'the Loans header shows the total owed: ' + (await txt('#lnTot')));
  await page.locator('#lnCard').screenshot({ path: OUT + '/loans-panel.png' });
  await page.click('#lnl .g:has-text("Car loan")');
  ok((await txt('#dlgT')) === 'Car loan' && /Owed today₪36,000/.test(await txt('#dlgB')) && /Paid off.*20\d\d/.test(await txt('#dlgB')), 'loan popup: owed today and payoff date');
  await page.click('#dlgX');
  ok(/−₪[\d,]+/.test(await txt('#lnl .g:has-text("Loan from parents")')), 'loans show what is owed as a negative balance');
  await page.click('#goals .g:has-text("Family vacation")');
  ok((await page.locator('#dlgB .dr').count()) >= 3 + 6 && (await txt('#dlgB')).includes('Aug 2032'), 'recurring goal popup lists each year');
  await page.screenshot({ path: OUT + '/popup-recurring.png' });
  await page.click('#dlgX');
  await page.click('#goals .g[data-res]');
  ok((await txt('#dlgT')) === 'Rainy day fund', 'rainy day fund row opens its popup');
  await page.click('#dlgX');
  await page.click('#goals .g:has-text("Car") input[type=checkbox]');
  ok(!(await dlgOpen()), 'tapping the spend checkbox does not open the popup');
  await page.click('#goals .g:has-text("Car") input[type=checkbox]');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll at phone width');

  // 5c. Ask AI.
  const dlgOpen2 = () => page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).open);
  const chatOpen = () => page.evaluate(() => (document.getElementById('aiChat') as HTMLDialogElement).open);
  ok(await page.isVisible('#aiBtn') && (await txt('#aiBtn')) === '💬 Ask AI', 'a floating 💬 Ask AI button is on the main screen');
  await page.click('#aiBtn');
  ok((await txt('#dlgB .ai-tip')).includes('Don’t send my data'), 'the privacy warning explains the 🔒 Don’t send my data option');
  ok((await txt('#dlgT')) === '⚠️ Your data goes to Google’s AI' && (await page.isVisible('.ai-warn')) && /sheet’s numbers.*Google Gemini/.test(await txt('#dlgB')) && /developer never sees/.test(await txt('#dlgB')), 'first time: red privacy warning');
  await page.screenshot({ path: OUT + '/ai-warning.png' });
  await page.click('[data-ai=cancel]');
  ok(!(await dlgOpen2()) && !(await page.evaluate(() => localStorage.getItem('fp_ai_ok'))), 'Cancel closes it and remembers nothing');
  await page.click('#aiBtn');
  await page.click('[data-ai=agree]');
  ok((await txt('#dlgT')).includes('Connect your free Gemini key') && (await page.locator('#dlgB ol.steps li').count()) === 4 && (await page.getAttribute('#dlgB a.hwlink', 'href')) === 'https://aistudio.google.com/apikey', 'then step-by-step key setup with a link to AI Studio');
  await page.screenshot({ path: OUT + '/ai-key.png' });
  ok((await txt('#dlgB ol.steps')).includes('tap Done at the top') && !(await txt('#dlgB')).includes('AIza'), 'the steps say how to come back, and assume no key format');
  // Going to AI Studio: even if the phone reloads the app, the setup comes back.
  const [studio] = await Promise.all([ctx.waitForEvent('page'), page.click('#aiStudio')]);
  await studio.close();
  ok((await page.evaluate(() => localStorage.getItem('fp_ai_setup'))) === '1', 'tapping the AI Studio link remembers the setup is in progress');
  await page.reload();
  await page.click('#signIn');
  await page.waitForSelector('#app:not([hidden])');
  await page.waitForFunction(() => (document.getElementById('dlg') as HTMLDialogElement).open);
  ok((await txt('#dlgT')).includes('Connect your free Gemini key') && (await txt('#aiKMsg')).startsWith('Welcome back'), 'coming back (even after a reload) reopens the key setup: ' + (await txt('#aiKMsg')));
  // Until a key works, the full warning comes back on every new opening.
  await page.click('#dlgX');
  await page.click('#aiBtn');
  ok((await txt('#dlgT')).includes('Connect your free Gemini key'), 'in the same opening, accepted once is enough');
  await page.click('#dlgX');
  await page.reload();
  await page.click('#signIn');
  await page.waitForSelector('#app:not([hidden])');
  await page.click('#aiBtn');
  ok((await txt('#dlgT')) === '⚠️ Your data goes to Google’s AI', 'no working key yet: the full privacy warning shows again after reopening');
  await page.click('[data-ai=agree]');
  // A key whose project is on prepaid billing with no credit (the real case seen on a phone).
  await page.fill('#aiKey', 'AQ.NOCREDIT' + 'x'.repeat(20));
  await page.click('[data-ai=savekey]');
  await page.waitForFunction(() => /paid|billing/.test(document.getElementById('aiKMsg')!.textContent!));
  ok((await txt('#aiKMsg')).includes('set up for paid (prepaid) use') && (await page.getAttribute('#aiKMsg a', 'href')) === 'https://ai.studio/projects' && !(await page.evaluate(() => localStorage.getItem('fp_ai_key'))), 'a key whose project has no credit gets a plain explanation and a link, and is not saved');
  await page.fill('#aiKey', 'sk-too-short');
  await page.click('[data-ai=savekey]');
  ok((await txt('#aiKMsg')).includes('too short'), 'only an obviously wrong key is caught before testing');
  const KEY = 'AQ.' + 'Ab3_-'.repeat(8);
  await page.fill('#aiKey', '  ' + KEY + '\n');
  await page.click('[data-ai=savekey]');
  await page.waitForFunction(() => (document.getElementById('aiChat') as HTMLDialogElement).open);
  aiCalls.splice(0, aiCalls.length - 1); // keep only the successful test call
  ok(aiCalls.length === 1 && aiCalls[0].key === KEY && !aiCalls[0].url.includes(KEY), 'a key in another format is tested for real (spaces removed, sent in a header), then the chat opens');
  ok(!(await page.evaluate(() => localStorage.getItem('fp_ai_setup'))), 'once the key works, the setup is no longer pending');
  ok((await page.locator('#aiLog .ai-ex button').count()) === 3, 'the chat suggests example questions');
  await page.fill('#aiIn', 'How many holdings with Vendor 2?');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .ai-msg.bot:not(.wait)');
  const sys = aiCalls[1].body.systemInstruction.parts[0].text;
  ok((await txt('#aiLog .ai-msg.bot')) === 'Answer to: How many holdings with Vendor 2?' && (await page.$eval('#aiLog .ai-msg.bot b', (b) => b.textContent)) === 'Answer', 'the answer shows in the chat (bold kept)');
  ok(sys.includes('"vendor":"Vendor 2"') && sys.includes('APP RESULTS') && sys.includes('"freeToday"') && sys.includes('APP GUIDE') && !/account_number/.test(sys), 'the AI gets the sheet, the app’s results and the guide, never account numbers');
  await page.click('#aiLog .ai-ex button >> nth=0').catch(() => {});
  await page.fill('#aiIn', 'And Vendor 3?');
  await page.press('#aiIn', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('#aiLog .ai-msg.bot:not(.wait)').length === 2);
  ok(aiCalls[aiCalls.length - 1].body.contents.map((c) => c.role).join() === 'user,model,user', 'follow-up questions include the conversation so far');
  await page.screenshot({ path: OUT + '/ai-chat.png' });
  // Phone keyboard open: the visible area shrinks; the whole chat must stay on screen.
  const full = page.viewportSize()!;
  await page.setViewportSize({ width: full.width, height: 380 });
  await page.waitForTimeout(300);
  const box = await page.evaluate(() => {
    const r = document.getElementById('aiChat')!.getBoundingClientRect();
    const h = document.getElementById('aiT')!.getBoundingClientRect();
    const i = document.getElementById('aiIn')!.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, title: h.top, input: i.bottom, vh: window.visualViewport!.height };
  });
  ok(box.top >= 0 && box.title >= 0 && box.bottom <= box.vh && box.input <= box.vh, 'with the keyboard up, the chat fits above it: title and input both visible ' + JSON.stringify(box));
  await page.screenshot({ path: OUT + '/ai-keyboard.png' });
  await page.setViewportSize(full);
  // 🔒 Don't send my data.
  ok(!(await page.isChecked('#aiPriv')), '🔒 Don’t send my data starts unticked');
  await page.check('#aiPriv');
  ok((await page.locator('#aiLog .ai-msg.bot').count()) === 0 && (await txt('#aiLog .ai-msg.note')).includes('Your data isn’t sent') && (await txt('#aiLog .ai-ex')).includes('How do I add a loan?'), 'ticking it starts a new conversation with app-only example questions');
  await page.fill('#aiIn', 'How does free money work?');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .ai-msg.bot:not(.wait)');
  const priv = aiCalls[aiCalls.length - 1].body;
  const ps = priv.systemInstruction.parts[0].text;
  ok(!ps.includes('SHEET DATA') && !ps.includes('APP RESULTS') && !ps.includes('Vendor 2') && !ps.includes('Broker C') && ps.includes('APP GUIDE') && priv.contents.length === 1, 'with it ticked, only the question and the guide are sent: no sheet, no results, no earlier answers');
  await page.screenshot({ path: OUT + '/ai-private.png' });
  await page.click('#aiX');
  await page.click('#aiBtn');
  ok(await page.isChecked('#aiPriv'), 'the choice is remembered');
  await page.uncheck('#aiPriv');
  ok((await txt('#aiLog .ai-msg.note')).includes('sent with each question again'), 'unticking says the numbers are sent again');
  await page.fill('#aiIn', 'Total?');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .ai-msg.bot:not(.wait)');
  ok(aiCalls[aiCalls.length - 1].body.systemInstruction.parts[0].text.includes('SHEET DATA'), 'unticked, the sheet is included again');
  const aiStored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  ok(!aiStored.includes('Vendor 2') && !aiStored.includes('Answer'), 'no questions or answers are saved on the phone');
  aiMode = 'limit';
  await page.fill('#aiIn', 'Another one');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .ai-msg.err');
  ok((await txt('#aiLog .ai-msg.err')).includes('free limit'), 'the free-tier limit shows a plain message');
  aiMode = 'busy';
  await page.fill('#aiIn', 'One more');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .ai-msg.err:has-text("busy")', { timeout: 15000 });
  ok((await txt('#aiLog .ai-msg.err')).includes('Your key is fine'), 'when Google’s AI is busy (503), after trying other models the chat says so plainly');
  aiMode = 'ok';
  await page.click('#aiX');
  // The dialog's close event fires a moment after the tap.
  const forgot = await page.waitForFunction(() => document.getElementById('aiLog')!.innerHTML === '', null, { timeout: 3000 }).then(() => true, () => false);
  ok(forgot, 'closing the chat forgets the conversation');
  await page.click('#aiBtn');
  ok((await chatOpen()) && !(await dlgOpen2()), 'during the same opening, the chat opens straight away');
  ok(!(await page.evaluate(() => document.activeElement?.id === 'aiIn')), 'opening the chat does not pop the keyboard up by itself');
  await page.click('#aiX');
  // Hebrew: the AI screens are translated too.
  await page.click('#lb');
  await page.click('#aiBtn');
  ok((await txt('#aiChat .ai-foot')).includes('שום דבר לא נשמר') && (await page.getAttribute('#aiIn', 'placeholder'))!.includes('שאלו'), 'the chat is in Hebrew in Hebrew mode');
  await page.click('#aiX');
  await page.click('#lb');

  // 5d. History log (v1.42, v1.43): on, every 7 days; two made-up past lines (old header, no detail) whose stamp
  // differs from today's data, so the app logs a line now (bringing the header up to date) and draws the past.
  const ago = (m: number) => { const x = new Date(); x.setMonth(x.getMonth() - m); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')} 09:00`; };
  tabs.Settings = [...tabs.Settings.filter((r) => r[0] !== 'history_interval_days'), ['history_interval_days', 7]];
  tabs.History = [
    ['date', 'reason', 'total_pre_tax_ILS', 'total_post_tax_ILS', 'liquid_post_tax_ILS', 'pension_ILS', 'free_money_ILS', 'retirement_year', 'projected_post_tax_at_retirement_ILS', 'fingerprint', 'app_version'],
    [ago(6), 'first', 900000, 800000, 700000, 300000, 50000, 2035, 2000000, 'old00000', '1.0.0'],
    [ago(3), 'interval', 950000, 840000, 720000, 310000, 60000, 2035, 2100000, 'old00000', '1.0.0'],
  ];
  let hw0 = writes.length;
  await page.click('#reload');
  await page.waitForFunction(() => document.querySelectorAll('#chart .pastln').length === 2);
  await page.waitForTimeout(800);
  const hw = writes.slice(hw0).map((w) => w.method + ' ' + w.url);
  ok(hw.includes(`PUT /v4/spreadsheets/${SHEET}/values/'History'!A1`) && hw.includes(`POST /v4/spreadsheets/${SHEET}/values/'History'!A1:append`) && !hw.some((u) => /HistoryDetail|:batchUpdate$/.test(u)), 'History: a line is logged on load, and an older header gets the detail column (no HistoryDetail tab any more): ' + hw.join(' | '));
  const hl = tabs.History[3] as unknown[];
  const det = JSON.parse(String(hl[11] ?? '{}')) as Record<string, unknown[]>;
  ok(tabs.History.length === 4 && hl[1] === 'change' && Number(hl[2]) > 0 && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(String(hl[0])) && (tabs.History[0] as string[])[11] === 'detail' && Object.keys(det).length >= 4 && Array.isArray(det.H1), 'logged because the data changed, with every holding in the detail cell: ' + Object.keys(det).join(','));
  ok((await page.locator('#chart .pastln').count()) === 2 && (await page.locator('#chart rect.past').count()) === 1, 'the projection chart shows the logged past left of today');
  hw0 = writes.length;
  await page.click('#reload');
  await page.waitForSelector('#chart .pastln', { state: 'attached' });
  await page.waitForTimeout(800);
  ok(!writes.slice(hw0).some((w) => /History/.test(w.url)) && tabs.History.length === 4, 'reloading with nothing changed (and under 7 days) logs nothing');
  // A change later the same day replaces today's line instead of adding one.
  tabs.Holdings = tabs.Holdings.map((r, i) => (i === 1 ? r.map((v, j) => (j === (tabs.Holdings[0] as string[]).indexOf('current_amount') ? Number(v) + 1000 : v)) : r));
  hw0 = writes.length;
  await page.click('#reload');
  await page.waitForTimeout(1500);
  ok(writes.slice(hw0).some((w) => w.method === 'PUT' && w.url.endsWith(`values/'History'!A4`)) && tabs.History.length === 4, 'a change later the same day replaces that day’s line (one line a day)');
  tabs.Holdings = tabs.Holdings.map((r, i) => (i === 1 ? r.map((v, j) => (j === (tabs.Holdings[0] as string[]).indexOf('current_amount') ? Number(v) - 1000 : v)) : r));
  tabs.Settings = tabs.Settings.map((r) => (r[0] === 'history_interval_days' ? ['history_interval_days', 0] : r));
  delete tabs.History;

  // 5e. 🛟 Backups (v1.43): off until turned on (one Drive permission); back up now; restore from Drive into a new sheet.
  await page.click('#reload');
  await page.waitForSelector('#app:not([hidden])');
  await page.waitForTimeout(500);
  ok(driveCalls.length === 0, 'Drive is not touched until backups are turned on');
  ok((await txt('#bkLast2')) === 'Drive backups are off' && (await page.isVisible('#bkLine')), 'the Backups button has its own line, saying backups are off');
  await page.click('#bkBtn');
  ok((await txt('#dlgB')).includes('Off') && (await page.isVisible('#bkOnB')), 'the Backups window: off, with a Turn on button and what the permission allows');
  await page.click('#bkOnB');
  await page.waitForSelector('#bkNow');
  ok((await txt('#dlgB')).includes('On') && driveCalls.some((c) => c.startsWith('GET /drive/v3/files')), 'turning on asks Google for Drive too, then lists the backups');
  await page.click('#bkNow');
  await page.waitForFunction(() => /Backed up to Drive/.test(document.getElementById('bkMsg')!.textContent!));
  const up = driveFiles[driveFiles.length - 1];
  const upB = JSON.parse(up.content);
  ok(up.appProperties.sheet === SHEET && up.appProperties.kind === 'manual' && upB.app === 'finance-planner' && upB.tabs.Holdings.length === tabs.Holdings.length && Object.keys(upB.tabs).includes('Goals') && /^Finance Planner backup \d{4}-\d\d-\d\d \d{4} manual - Test sheet\.json$/.test(up.name), 'Back up now: every tab, as a small JSON file in the Drive folder: ' + up.name);
  await page.waitForSelector('#bkList [data-bk]');
  ok((await page.locator('#bkList .bkrow').count()) === driveFiles.length, 'the list shows the backups');
  ok(/^Last backup: \d+ \w+ \d{4}/.test(await txt('#bkLast2')), 'the line under the button shows the last backup: ' + (await txt('#bkLast2')));
  await page.click('#bkList [data-bk]');
  await page.waitForSelector('#bkNew');
  ok(/Holdings/.test(await txt('#dlgB')) && /Goals/.test(await txt('#dlgB')), 'picking a backup shows what is in it and the two ways to restore');
  await page.screenshot({ path: OUT + '/backups.png' });
  const created: string[] = [];
  await page.route('https://sheets.googleapis.com/v4/spreadsheets', async (route) => {
    created.push(route.request().postData() ?? '');
    return route.fulfill({ json: { spreadsheetId: 'RESTORED_SHEET_000000000000000000000000' } });
  });
  hw0 = writes.length;
  await page.click('#bkNew');
  await page.waitForFunction(() => !(document.getElementById('dlg') as HTMLDialogElement).open);
  await page.waitForTimeout(800);
  const restW = writes.slice(hw0).filter((w) => w.url.includes('RESTORED_SHEET'));
  ok(created.length === 1 && JSON.parse(created[0]).sheets.length === Object.keys(upB.tabs).length && restW.some((w) => w.url.endsWith('values:batchUpdate')), 'Restore into a new sheet: a new spreadsheet with the same tabs, filled in');
  // A new sheet gets the one-time sheet check first, then opens.
  await page.waitForSelector('#setupCheck:not([hidden])');
  await page.click('#openApp');
  await page.waitForSelector('#app:not([hidden])');
  ok((await page.$eval('#sheetSel', (e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent ?? '')).startsWith('restored'), 'and the app switches to it (saved in the sheet list)');
  await page.unroute('https://sheets.googleapis.com/v4/spreadsheets');
  // Back to the test sheet, and drop the restored one from the phone's list.
  await page.selectOption('#sheetSel', SHEET);
  await page.waitForSelector('#app:not([hidden])');
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    const k = 'fp_sheets';
    localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k) || '[]').filter((x: { id: string }) => !x.id.startsWith('RESTORED'))));
  });

  // 6. Errors: rate limit, offline, missing tab.
  sheetsMode = 'ratelimit';
  await page.click('#reload');
  await page.waitForFunction(() => !document.getElementById('msg')!.hidden && /limiting/.test(document.getElementById('msg')!.textContent!));
  ok(true, 'rate limit shows a plain message');
  sheetsMode = 'ok';
  await ctx.setOffline(true);
  sheetsMode = 'offline';
  await page.click('#reload');
  await page.waitForFunction(() => /Could not reach Google/.test(document.getElementById('msg')!.textContent!));
  ok(true, 'offline shows a plain message: ' + (await txt('#msg')));
  await ctx.setOffline(false);
  sheetsMode = 'ok';
  const goals = tabs.Goals;
  tabs = { ...tabs };
  delete tabs.Goals;
  await page.click('#reload');
  await page.waitForSelector('#setupCheck:not([hidden])');
  ok((await page.isDisabled('#openApp')) && (await txt('#chkList')).includes('Goals tab✗ missing'), 'missing Goals tab blocks with the checklist');
  tabs = { ...tabs, Goals: goals };
  await page.click('#chkAgain');
  await page.waitForSelector('#app:not([hidden])');
  ok(true, 'Check again recovers once the tab is back');

  // 7. Privacy: nothing but choices on the phone; token gone after a restart.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  ok(!stored.includes('FAKE') && !/\d{5,}/.test(stored.replace(/TESTSHEET_\w+/g, '').replace(/RESTORED_SHEET_\w+/g, '')), 'no token or amounts in local storage: ' + Object.keys(JSON.parse(stored)).join(', '));
  await page.reload();
  await page.waitForSelector('#setupSign:not([hidden])');
  ok((await txt('#signH')) === 'Sign in again', 'after restart the token is gone: "Sign in again"');
  await page.click('#signIn');
  await page.waitForSelector('#app:not([hidden])');
  ok(true, 'one tap back in (no checklist on later runs)');
  // Ask AI after reopening: a short reminder; "Don't show again" only from the 4th time.
  for (let i = 1; i <= 4; i++) {
    if (i > 1) {
      await page.reload();
      await page.click('#signIn');
      await page.waitForSelector('#app:not([hidden])');
    }
    await page.click('#aiBtn');
    const isReminder = (await txt('#dlgT')) === '🥱🧑‍⚖️ The fine print, once more';
    const hasQuiet = (await page.locator('#aiQuietChk').count()) === 1;
    if (!isReminder || hasQuiet !== (i === 4)) fail(`reminder ${i}: shown=${isReminder}, don't-show-again=${hasQuiet}`);
    if (i === 1) await page.screenshot({ path: OUT + '/ai-reminder.png' });
    if (i === 4) await page.check('#aiQuietChk');
    await page.click('[data-ai=gotit]');
    await page.waitForFunction(() => (document.getElementById('aiChat') as HTMLDialogElement).open);
    await page.click('#aiX');
  }
  ok(true, 'after reopening, a 🥱🧑‍⚖️ reminder shows once per opening, with "Don’t show again" from the 4th time');
  await page.reload();
  await page.click('#signIn');
  await page.waitForSelector('#app:not([hidden])');
  await page.click('#aiBtn');
  ok((await chatOpen()) && !(await dlgOpen2()), 'after "Don’t show again", the chat opens directly');
  await page.click('#aiRm');
  ok(!(await page.evaluate(() => localStorage.getItem('fp_ai_key'))), 'Remove AI key deletes it from the phone');
  await page.click('#dlgX');
  await page.click('#aiBtn');
  ok((await txt('#dlgT')) === '⚠️ Your data goes to Google’s AI', 'after removing the key, the full privacy warning comes back first');
  await page.click('[data-ai=agree]');
  ok((await txt('#dlgT')).includes('Connect your free Gemini key'), 'then the key setup');
  // The real case seen on a phone: a new key, but Google answers 503 (busy).
  await page.fill('#aiKey', 'AQ.BUSY' + 'x'.repeat(20));
  await page.click('[data-ai=savekey]');
  await page.waitForFunction(() => (document.getElementById('aiChat') as HTMLDialogElement).open, null, { timeout: 15000 });
  ok((await txt('#aiLog .ai-msg.err')).includes('Your key works and is saved') && !!(await page.evaluate(() => localStorage.getItem('fp_ai_key'))), 'a 503 during setup: the key is saved and the chat opens, saying Google is busy');
  await page.click('#aiX');

  // 7b. After a deploy: the app notices the newer version and reloads once (never loops).
  let loads = 0;
  page.on('load', () => loads++);
  await page.route('**/version.json', (r) => r.fulfill({ json: { version: '99.0.0' } }));
  await page.reload();
  await page.waitForTimeout(3000);
  ok(loads === 2, 'a newer version on the site makes the app reload once to pick it up, and not loop (' + loads + ' loads)');
  await page.unroute('**/version.json');

  // 8. Sign-in test screen: both methods.
  await page.goto(URL0 + '?diag');
  await page.click('#dPopup');
  await page.waitForFunction(() => /Popup sign-in OK/.test(document.getElementById('diagOut')!.textContent!));
  ok(true, 'diag: popup method works');
  await page.click('#dRedir');
  await page.waitForFunction(() => /Redirect sign-in OK/.test(document.getElementById('diagOut')?.textContent ?? ''));
  ok(page.url().endsWith('?diag') && !page.url().includes('access_token'), 'diag: redirect method returns to the test screen, token out of the URL');
  await page.click('#dRead');
  await page.waitForFunction(() => document.getElementById('diagOut')!.textContent!.includes('Test read'));
  ok((await txt('#diagOut')).includes('Test read OK'), 'diag: test read works');
  await page.screenshot({ path: OUT + '/diag.png', fullPage: true });

  // 9. Forget this sheet.
  await page.click('#dBack');
  await page.waitForSelector('#app:not([hidden])');

  // 8b. Several sheets: nickname at the top, add, switch, remove one.
  const selText = () => page.$eval('#sheetSel', (s) => (s as HTMLSelectElement).selectedOptions[0]?.textContent ?? '');
  ok((await page.isVisible('#sheetBar')) && (await selText()) === 'Home', 'the sheet nickname is shown at the top: ' + (await selText()));
  await page.selectOption('#sheetSel', '__add');
  await page.waitForSelector('#setupSheet:not([hidden])');
  ok((await page.isVisible('#savedBox')) && (await txt('#savedSel')) === 'Home', 'adding a sheet lists the saved ones to go back to');
  await page.fill('#sid', 'https://docs.google.com/spreadsheets/d/SECONDSHEET_abcdefghijklmnopqrstuvwxyz0/edit');
  await page.fill('#snick', 'Parents');
  await page.click('#sidGo');
  await page.waitForSelector('#setupCheck:not([hidden])');
  ok(true, 'a new sheet gets its own sheet check');
  await page.click('#openApp');
  await page.waitForSelector('#app:not([hidden])');
  ok((await selText()) === 'Parents' && (await page.$$eval('#sheetSel option', (o) => o.map((x) => x.textContent).join('|'))) === 'Home|Parents|✏️ Rename this sheet|➕ Add a sheet', 'the new sheet is open; both nicknames are in the list');
  await page.selectOption('#sheetSel', SHEET);
  await page.waitForSelector('#app:not([hidden])');
  await page.waitForFunction(() => (document.getElementById('sheetSel') as HTMLSelectElement).selectedOptions[0]?.textContent === 'Home');
  ok(!(await page.isVisible('#setupCheck')), 'switching back opens Home straight away (already checked)');
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem('fp_sheets')!) as { id: string; nick: string }[]);
  ok(ids.length === 2 && ids.every((x) => !x.id.includes('/') && !x.id.includes('http')), 'the phone keeps sheet IDs and nicknames only: ' + JSON.stringify(ids.map((x) => x.nick)));
  await page.evaluate(() => { (window as unknown as { prompt: () => string }).prompt = () => 'Family'; });
  await page.selectOption('#sheetSel', '__rename');
  ok((await selText()) === 'Family', 'rename the current sheet');
  await page.selectOption('#sheetSel', ids[1].id);
  await page.waitForFunction(() => (document.getElementById('sheetSel') as HTMLSelectElement).selectedOptions[0]?.textContent === 'Parents');
  await page.click('#forget');
  await page.waitForSelector('#setupSheet:not([hidden])');
  ok((await txt('#savedSel')) === 'Family' && (await page.evaluate(() => localStorage.getItem('fp_client_id'))) !== null, 'Remove this sheet removes only that sheet; the rest stays');
  await page.click('#savedGo');
  await page.waitForSelector('#app:not([hidden])');
  ok((await selText()) === 'Family', 'pick a saved sheet on the setup screen');
  await page.click('#forget');
  await page.waitForSelector('#setupSheet:not([hidden])');
  const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('fp_')));
  ok(left.length === 0, 'removing the last sheet wipes everything stored (' + left.join(',') + ')');

  ok(badAuth === 0, 'every Sheets call carried the token');
  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
})();
