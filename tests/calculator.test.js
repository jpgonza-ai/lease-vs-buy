/* Lease vs. Buy calculator: math checks.
   Run with:  node tests/calculator.test.js
   Loads the <script> from index.html (its math functions don't touch the
   page) and checks the formulas against textbook values and against
   each other. Prints PASS/FAIL per check and exits non-zero on failure. */
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const code = html.match(/<script>([\s\S]*)<\/script>/)[1];
const ctx = { Math, Array, isFinite, NaN, String, JSON };
vm.createContext(ctx);
vm.runInContext(code + ";Object.assign(this,{calculate,loanPayment,loanSchedule,npv,impliedLeaseRate,buildDefaults,combinedTaxRate,appreciatedValue,paymentForRate,estimateLeasePayment,monthsInYear,cumulative,crossings,niceStep,byYear})", ctx);

let fails = 0, count = 0;
function ok(name, actual, expected, tol = 0.01) {
  count++;
  const pass = typeof expected === "number" ? Math.abs(actual - expected) <= tol : JSON.stringify(actual) === JSON.stringify(expected);
  if (!pass) fails++;
  console.log((pass ? "PASS " : "FAIL ") + name + (pass ? "" : "  got " + JSON.stringify(actual) + ", expected " + JSON.stringify(expected)));
}
const COUNTRIES = ["US", "MX"], ASSETS = ["equipment", "vehicle", "technology", "realestate"];
/* Example inputs as the page uses them (real estate: appreciated end value). */
function example(country, asset, extra) {
  const d = Object.assign(ctx.buildDefaults(country, asset), extra || {});
  if (asset === "realestate") d.residual = ctx.appreciatedValue(d.price, d.appreciation, d.leaseTerm);
  return d;
}

console.log("— Core formulas —");
ok("Loan payment: $100k, 6% APR, 30 years = $599.55", ctx.loanPayment(100000, 6, 360), 599.55);
ok("Loan payment at 0% = principal / months", ctx.loanPayment(12000, 0, 12), 1000);
ok("Loan balance reaches zero", ctx.loanSchedule(90000, 8.5, 36).rows[35].balance, 0);
const cf = new Array(13).fill(0); cf[12] = 1000;
ok("NPV: $1,000 in 12 months at 10% = $909.09", ctx.npv(cf, 10), 909.09);
const lf = new Array(13).fill(0); lf[0] = -100; lf[12] = 110;
ok("IRR: 100 → 110 in a year", ctx.impliedLeaseRate(lf), (Math.pow(1.1, 1 / 12) - 1) * 1200, 1e-6);

console.log("— Taxes, IVA, real estate —");
ok("US combined tax: 21% + 6% state = 25.74%", ctx.combinedTaxRate({ country: "US", fedTax: 21, stateTax: 6 }), 25.74);
ok("MX tax = ISR", ctx.combinedTaxRate({ country: "MX", isrTax: 30 }), 30);
const v1 = { country: "US", price: 100000, deprRate: 100 / 7, residual: 40000, landPct: 0, leaseTerm: 36, leasePmt: 2150, leaseUpfront: 1500, leaseTiming: "advance", leaseEnd: "return", buyoutAmt: 35000, buyMethod: "loan", downPct: 10, loanApr: 8.5, loanTerm: 36, discRate: 9, fedTax: 25, stateTax: 0 };
const r1 = ctx.calculate(v1);
ok("Original v1 example: lease NPV after tax", r1.lease.npvAfter, 52462, 1);
ok("Original v1 example: buy NPV after tax", r1.buy.npvAfter, 53397, 1);
ok("Original v1 example: implied rate 9.10%", r1.impliedRate, 9.10, 0.005);
const mx = example("MX", "equipment");
const mxA = ctx.calculate(mx), mxB = ctx.calculate(Object.assign({}, mx, { ivaRate: 0, ivaCreditable: false }));
ok("Creditable IVA leaves lease NPV unchanged", mxA.lease.npvAfter, mxB.lease.npvAfter);
ok("Creditable IVA leaves buy NPV unchanged", mxA.buy.npvAfter, mxB.buy.npvAfter);
const mxNC = ctx.calculate(Object.assign({}, mx, { ivaCreditable: false }));
ok("Non-creditable IVA: lease cost × 1.16", mxNC.lease.npvPre, mxA.lease.npvPre * 1.16, 0.5);
ok("Non-creditable IVA on the price paid at signing", mxNC.buy.pre[0] - mxA.buy.pre[0], mx.price * 0.16);
const re = example("MX", "realestate");
ok("Appreciation: 4% a year for 5 years", re.residual, 20000000 * Math.pow(1.04, 5), 1);
const reNC = ctx.calculate(Object.assign({}, re, { ivaCreditable: false }));
ok("Real estate: depreciation on the building only", reNC.buy.depreciation, 20000000 * 0.7 * 1.16 * 0.05 * 5, 1);
const tech = example("MX", "technology");
ok("Depreciation stops at the full basis", ctx.calculate(Object.assign({}, tech, { leaseTerm: 48 })).buy.depreciation, tech.price, 0.5);

console.log("— Monthly view & chart helpers —");
ok("Months per year, 30-month term", [1, 2, 3].map((y) => ctx.monthsInYear(y, 30)), [12, 12, 6]);
const fl = new Array(31).fill(1); fl[0] = 0;
ok("Yearly totals with a partial final year", ctx.byYear(fl), [0, 12, 12, 6]);
ok("Cumulative sums", ctx.cumulative([5, 1, 2]), [5, 6, 8]);
ok("Break-even interpolation", ctx.crossings([0, 10, 20, 30], [10, 12, 14, 16]).map((c) => [+c.month.toFixed(3), +c.value.toFixed(3), c.atEnd]), [[1.25, 12.5, false]]);
ok("Axis steps", [0.7, 1.5, 2.2, 4, 7].map(ctx.niceStep), [1, 2, 2.5, 5, 10]);

console.log("— Estimate the payment mode —");
// (a) + (b) + (c) + (d): every country × asset × timing × end option.
// The payment from the entered rate, fed back as a typed quote, must give an
// implied rate equal to the entered rate. At full precision that holds to
// 0.0001 points. The page rounds the payment to whole currency units (what
// the locked field shows and every result uses); dropping up to half a unit
// can move the rate by a few hundredths on small payments, so for the
// rounded payment we check it is the nearest whole unit and that its rate
// lies between the rates of (exact − 0.5) and (exact + 0.5).
for (const country of COUNTRIES) for (const asset of ASSETS) for (const timing of ["advance", "arrears"]) for (const end of ["return", "buyout"]) {
  const inp = example(country, asset, { leaseMode: "estimate", leaseTiming: timing, leaseEnd: end });
  const pmt = ctx.estimateLeasePayment(inp);
  const exact = ctx.calculate(Object.assign({}, inp, { leaseMode: "quote", leasePmt: pmt })).impliedRate;
  const rateAt = (p) => ctx.calculate(Object.assign({}, inp, { leaseMode: "quote", leasePmt: p })).impliedRate;
  const whole = rateAt(Math.round(pmt)), lo = rateAt(pmt - 0.5), hi = rateAt(pmt + 0.5);
  ok(`(a) ${country} ${asset} ${timing} ${end}: payment ${pmt.toFixed(2)} → implied rate = ${inp.leaseRate}%`, exact, inp.leaseRate, 0.0001);
  ok(`(a) ${country} ${asset} ${timing} ${end}: shown as ${Math.round(pmt)} (whole units), rate ${whole.toFixed(3)}% within rounding of ${inp.leaseRate}%`,
    Math.abs(Math.round(pmt) - pmt) <= 0.5 && whole >= lo - 1e-9 && whole <= hi + 1e-9, true);
}
// (b) advance vs arrears: an annuity in arrears pays (1 + i) times the payment in advance
for (const country of COUNTRIES) {
  const base = example(country, "equipment");
  const adv = ctx.estimateLeasePayment(Object.assign({}, base, { leaseTiming: "advance" }));
  const arr = ctx.estimateLeasePayment(Object.assign({}, base, { leaseTiming: "arrears" }));
  ok(`(b) ${country}: arrears payment = advance payment × (1 + rate/12)`, arr, adv * (1 + base.leaseRate / 1200), 1e-6);
}
// (c) return vs buyout: payment changes by the PV of (residual − buyout) spread over the annuity
for (const country of COUNTRIES) {
  const base = example(country, "vehicle");
  const i = base.leaseRate / 1200, n = base.leaseTerm, v = 1 / (1 + i);
  let annuity = 0; for (let k = 0; k < n; k++) annuity += Math.pow(v, k);
  const ret = ctx.estimateLeasePayment(Object.assign({}, base, { leaseEnd: "return" }));
  const buy = ctx.estimateLeasePayment(Object.assign({}, base, { leaseEnd: "buyout" }));
  ok(`(c) ${country}: buyout payment − return payment = PV(residual − buyout) / annuity`, buy - ret, (base.residual - base.buyoutAmt) * Math.pow(v, n) / annuity, 1e-6);
}
// (d) US and MX specifics
for (const country of COUNTRIES) for (const asset of ASSETS) {
  const d = ctx.buildDefaults(country, asset);
  const a = { US: { equipment: 8.5, vehicle: 8, technology: 9, realestate: 7.5 }, MX: { equipment: 13, vehicle: 14, technology: 15, realestate: 12 } }[country][asset];
  const spread = { equipment: 0.6, vehicle: 0.3, technology: 0.8, realestate: 1.0 }[asset];
  ok(`(d) ${country} ${asset}: default lease rate = loan APR + spread`, d.leaseRate, a + spread, 1e-9);
  const e = ctx.estimateLeasePayment(example(country, asset));
  ok(`(d) ${country} ${asset}: example quote is the estimate rounded`, Math.abs(d.leasePmt - e) <= (country === "MX" ? 50 : 5), true);
}
const mxEst = example("MX", "equipment", { ivaCreditable: false });
const mxPmt = ctx.estimateLeasePayment(mxEst);
const mxRes = ctx.calculate(Object.assign({}, mxEst, { leasePmt: mxPmt }));
ok("(d) MX non-creditable IVA: estimate uses the price before IVA (implied rate unchanged)", mxRes.impliedRate, mxEst.leaseRate, 0.0001);
ok("(d) MX non-creditable IVA: cash payment = estimate × 1.16", mxRes.lease.monthly, mxPmt * 1.16, 1e-6);

console.log("\n" + (count - fails) + " of " + count + " checks passed" + (fails ? ", " + fails + " FAILED" : ""));
process.exit(fails ? 1 : 0);
