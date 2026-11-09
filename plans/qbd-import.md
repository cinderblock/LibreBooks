# QuickBooks Desktop import (`crates/lb-qbd`)

## Goal

Read the user's live QuickBooks Desktop (QBD) company into LibreBooks, **read-only**,
incrementally and idempotently, and prove the result with a parity check against
QBD's own balances. Phase 3 of `plans/librebooks.md`.

## Environment / context

- QB Bridge: `http://10.255.0.18:8743` (IPv4 literal), header `X-API-Key`, key in
  `Receipts/.env` as `QB_API_KEY` (read at runtime, never printed or committed).
  Envelope `{ok, data, meta}`; errors are FastAPI-wrapped:
  `{"detail":{"ok":false,"error":{"code","message"}}}` (unknown routes:
  `{"detail":"Not Found"}`).
- QBD is in daily use on `cad-3.tsl`; every bridge request hits the real
  QuickBooks. Keep live probing light, sequential, GET only.
- Probe scratch files live in `data/probe/` (gitignored). Never commit them.

## Decisions already made (don't re-ask)

- **GET only, by construction.** `BridgeClient` has one private request function
  and it is hard-wired to GET; a test scans the crate's sources for any other HTTP
  verb. (User rule: the books stay read-only until QBD is retired.)
- **Source id** is `qbd:<EIN digits>` (fallback: a slug of the legal name). It is
  bound to the company file on first sync (`qbd.source_id` setting); a later sync
  from a different QBD company is refused rather than merged.
- **Order of import** (dependency order, not the bridge's order): accounts
  (parents first) → classes → terms → payment methods → vendors → employees →
  other names → sales reps (they point at a vendor/employee/other name) →
  customers and jobs (they point at sales reps; parents first) → items (parents
  first) → non-payment transactions → payments and bill payments → deposits.
- **Skip unchanged records without fetching their lines**: the list row's
  `EditSequence` is compared with the stored one before the per-record GET.
- **Watermarks** are QBD's own `TimeModified` strings, passed back verbatim as
  `modified_after` (inclusive, so the boundary record is re-listed and skipped by
  `EditSequence`). A watermark never moves past a record that failed or was
  imported with a missing link, so it is retried on the next sync.
- **Payments whose target isn't importable** (e.g. a statement charge, which the
  bridge doesn't expose) are imported without that application rather than
  failing: the ledger is identical either way (applications move no money); the
  gap is reported.

## Plan / steps

1. Bridge probes (done, findings below) and this plan.
2. Crate skeleton: entities table, `BridgeClient`, `QbdSource` trait. (done)
3. qbXML helpers (`Record`: one-or-many, string scalars, refs, leftovers → `extra`). (done)
4. Normaliser for every exposed entity. (done)
5. Sync engine + `SyncReport`. (done)
6. Parity check + `ParityReport` (ts-rs). (done)
7. qbXML XML → JSON converter; QBWC sketch below. (done)
8. Tests: fixtures, mock bridge (axum), end-to-end sync, incremental, parity. (done)
9. Light live smoke test (`tests/qbd/live.rs`, ignored by default). (done; see
   progress log)
10. First full import with the user through the bridge. (done, see
    `plans/librebooks.md`)
11. Transports beside the bridge: the qbXML source, the Web Connector queue
    and SOAP endpoint, the SDK over COM, the server routes and settings, the
    CLI. (done 2026-10-20, commits `548bef9`, `1f8fa94`; see "Transports")
12. ▶ Hand over: the parent session tries the Web Connector against the
    user's QuickBooks (set-up steps below) and, on cad-3, the SDK transport
    from the desktop app or the CLI. The qbXML capability table
    (`qbxml::request::capabilities`) is from the OSR, not yet from a live
    QuickBooks: a parse error on one query (status 0x80040400 in the report)
    means an element that query doesn't accept; fix the table.

## How to run it

```rust
let key = lb_qbd::client::read_env_value(path_to_env, "QB_API_KEY")?.unwrap();
let client = lb_qbd::BridgeClient::new(lb_qbd::BridgeConfig::new("http://10.255.0.18:8743", key)?)?;
let report = lb_qbd::sync(&books, &client, &lb_qbd::SyncOptions::default(), &|p| { /* progress */ }).await?;
let parity = lb_qbd::parity(&books, &client, &lb_qbd::ParityOptions::default()).await?;
```

Over qbXML instead of the bridge (the Web Connector queue or the SDK):

```rust
// Web Connector: the server owns the queue; see lb_server::import. In short:
let (source, handle) = lb_qbd::qbwc::queued_source(QueueConfig::default());
// run `sync(&books, &source, …)` as a task; the SOAP handler drives `handle`
// through `qbwc::Session`. SDK (Windows, feature `qbsdk`, same machine as QBD):
let source = lb_qbd::sdk::sdk_source(&SdkConfig::default())?;
```

`SyncOptions { sweep: true, .. }` finds deletions (lists every id again);
`full: true` ignores watermarks; `reimport: true` re-imports unchanged records
(after the importer improves). `txn_limit` / `txn_from` / `txn_to` make a
partial run that leaves watermarks alone. The UI types (`SyncReport`,
`ParityReport`…) export with ts-rs: add `-p lb-qbd` to `gen:types` in the root
`package.json`.

## Findings / gotchas (from live probes, 2026-10-19)

- **`active` defaults to `ActiveOnly`** on list endpoints. The importer must send
  `active=All` or inactive accounts/names/items silently vanish.
- **`max_returned` defaults to 100**; without an iterator a list is silently
  truncated. Max is 5000.
- **Iterators are not supported** for Account, Terms, Employee, OtherName,
  TimeTracking (and, presumably, Class, PaymentMethod, SalesRep, PayrollItemWage):
  the bridge answers 400 `ITERATOR_NOT_SUPPORTED`. The client falls back to one
  `max_returned=5000` call; for transaction types it bisects the date range if a
  call comes back full.
- Iterator protocol: `iterator_id=Start`, then the returned `meta.iterator_id`
  (constant across pages) until `meta.remaining == 0`. Re-sending the same
  filters with the iterator id works.
- **`modified_after`** is inclusive (`>=`) and accepts both naive local time and
  QBD's `-08:00` form (same results).
- Not found: 404 `{"detail":{"ok":false,"error":{"code":"NOT_FOUND",...}}}`.
- **Company file has no stable id** in `/company` (no GUID). EIN is the most stable
  field.
- **`ListID`s are not unique across lists.** In the user's file five Terms and
  five Payment Methods share ids (`80000003-<same timestamp>`…): each list numbers
  from its own counter and lists created together share the timestamp. Every
  lookup must name the list (`extref::get` with a kind); lb-store's
  `get_any_kind` doc claimed otherwise and was corrected. `TxnID`s do come from
  one company-wide counter.
- `/company` took 19 s on a cold connection; everything else 0.1–0.4 s. Timeouts
  must be generous (default 120 s).
- **Report basis**: this company's `SummaryReportBasis` preference is **Cash**, so
  reports must ask for `basis=Accrual` explicitly.
- **Account `Balance` semantics**: balance-sheet accounts: the balance as of now,
  natural sign (credit cards and liabilities positive when owed). Income-statement
  accounts: the **all-time cumulative** balance since the company began, natural
  sign. Proven: Σ P&L `Balance` (debit-positive) = trial balance Retained Earnings
  row + Σ P&L trial balance rows, to the cent.
  `Retained Earnings` `Balance` is only its direct postings (0 here).
  `TotalBalance` = own + subaccounts.
- **Trial balance report** is "as of" `to_date` only (`from_date` changes nothing):
  balance-sheet accounts as of the date, P&L accounts fiscal-year-to-date, Retained
  Earnings = prior years' P&L + its own postings. Shape: `{title, subtitle, basis,
  columns:[{id,type,title}], rows:[{type:"DataRow"|"TotalRow", label, values:{"1":
  name, "2": debit, "3": credit}}]}`; rows are only accounts with a balance; labels
  are account full names.
- Bridge GL report rows have no TxnID (from the master plan): totals only.
- **Generic `/items` drops the item type**: records carry no `ItemServiceRet` etc.
  Classify with the typed lists (`/items/service`, `/items/non-inventory`,
  `/items/inventory`) plus shape: `SalesOrPurchase`/`SalesAndPurchase` in neither
  typed list ⇒ Other Charge; `DiscountRate`/`DiscountRatePercent` ⇒ Discount;
  `IsPrintItemsInGroup` ⇒ Group; `TaxRate` ⇒ Sales Tax; `ItemSalesTaxRef` only ⇒
  Sales Tax Group; `DepositToAccountRef`/`PaymentMethodRef` ⇒ Payment; otherwise ⇒
  Subtotal. Subtotal/payment items have no `FullName`.
- QBD's hidden `ReimbursableExpenseGroup` item is a Group with no members
  (LibreBooks refuses memberless groups): skipped and reported; invoice group lines
  that use it become text lines.
- **Line order**: `JournalDebitLine` and `JournalCreditLine` (and item vs group
  lines) arrive in separate keys. `TxnLineID` is `<hex counter>-<timestamp>`; the
  hex counter is company-wide and increasing, so sorting by it restores entry order
  (lines added in a later edit sort last).
- `EditSequence` is a Unix timestamp of the last edit.
- **`AppliedToTxnRet.LinkedTxn` lists *other* transactions linked to the target**,
  not only the credits this payment used: a $500 payment's applied-to invoice
  listed a *different* $1,500 `ReceivePayment` (`Amount: "-1500.00"`). Credits
  (`TxnType` CreditMemo / VendorCredit) found there are therefore de-duplicated:
  the first payment imported that lists a (credit, invoice) pair claims it.
- **No `LinkedTxn` on credit memos or invoices** (the bridge doesn't ask QBD for
  `IncludeLinkedTxns`). A credit memo applied straight to an invoice, without a
  payment, is invisible; the open-balance comparison flags it.
- Voided transactions have no flag: amounts are zero and the memo starts `VOID:`.
- Payroll: payroll items, paychecks and liability checks are imported over
  qbXML since 2026-11-09 (see "Payroll over qbXML"); the bridge lists wage items
  only. Employee
  personal fields (birth date, gender, ethnicity, SSN) are deliberately not
  imported; `IsPersonalDataAccessAllowed` is false anyway.
- Volumes (2026-10-19): 160 accounts, 95 customers/jobs, ~370 vendors, 2
  employees, 30 items, 9 payment methods, 0 classes, 0 sales reps;
  checks 6163, deposits 602, invoices 616, payments 498, journal entries 186,
  credit memos 22; **0 bills, 0 bill payments**, 0 estimates, 0 sales receipts,
  0 purchase orders. Sales tax is off (no `SalesTaxPreferences`).
- **First full import cost**: ~8,100 transactions × one detail GET each (lists omit
  lines) ≈ 8,100 requests, ~45 min at the default 100 ms politeness delay.

## Bridge gaps (what the parity check will show)

Not exposed: CreditCardCharge, CreditCardCredit, Transfer, VendorCredit,
ItemReceipt, BillPaymentCreditCard, SalesTaxPaymentCheck, InventoryAdjustment,
Charge (statement charges), SalesOrder, Paycheck, LiabilityCheck, BuildAssembly,
ItemSalesTax/ItemSalesTaxGroup lists, SalesTaxCode list, PayrollItemNonWage list, customer/vendor/job type
lists, price levels, TxnDeleted. This company has two credit card accounts, so
their balances will be off by exactly the missing charges/credits/payments.

## Beyond the bridge (qbXML transports)

Checked against Intuit's own schema, `qbxml130.xsd` and `qbxmlops130.xsd`, in
`C:\Program Files\Intuit\IDN\Common	oolsalidator` on cad-3 (not ours to commit).

| qbXML | LibreBooks | Query carries |
| --- | --- | --- |
| `CreditCardCharge`, `CreditCardCredit` | same | `IncludeLineItems`, `OwnerID` |
| `BillPaymentCreditCard` | same | `IncludeLineItems`, `OwnerID` |
| `VendorCredit`, `ItemReceipt` | same | adds `IncludeLinkedTxns` |
| `SalesTaxPaymentCheck`, `InventoryAdjustment` | same | `IncludeLineItems`, `OwnerID` |
| `Transfer` | same | no lines, no `EntityFilter`, no `OwnerID` |
| `Charge` | `StatementCharge` | `IncludeLinkedTxns`, `OwnerID` only |
| `BuildAssembly` | same | `IncludeComponentLineItems`, `OwnerID` |
| `PayrollItemWage`, `PayrollItemNonWage` | `PayrollItem` (list `payroll_item`) | `ActiveStatus`, `FromModifiedDate` only (no `OwnerID`); the bridge has the wage list only |
| `Paycheck`, `PayrollLiabilityCheck` | `Paycheck`, `LiabilityCheck` | no query exists: the general detail **Journal** report (`GeneralDetailReportQueryRq`), see "Payroll over qbXML". **Not seen live.** |
| `ARRefundCreditCard` | no LibreBooks type yet | |

`ModifiedDateRangeFilter` and `TxnDateRangeFilter` are a **choice** in the schema:
sending both is a parse error, so a dated run sends only the date range.

**Census.** `TransactionQueryRq` (`SummaryOnly`, returning `TxnType` and `TxnID`)
counts every transaction by type in one paged query. Gaps then report what this
company really has, not a blanket list. Paychecks and liability checks count as
imported where the transport serves them (qbXML), so a census match is the check
that the Journal report listed every one of them.

## Payroll over qbXML (2026-11-09, branch `worktree-agent-a50c8622bb9181303`)

**Not seen live**: the user's company has no paychecks (census, 2026-10-31). Built
against Intuit's schema as remembered (the xsd on cad-3 wasn't reachable from
here) and the fake QuickBooks, which mirrors it. Payroll design: `plans/payroll.md`.

- **Payroll items.** `PayrollItemWageQueryRq` / `PayrollItemNonWageQueryRq`
  (`ActiveStatus All`, `FromModifiedDate`; no iterator, no `OwnerID`). Synced
  after items, before transactions; external refs per list (`PayrollItemWage`,
  `PayrollItemNonWage`: the two lists' `ListID`s can coincide, as Terms' and
  Payment Methods' do; the resolver decides by name then). `WageType`
  `SalaryRegular`/`HourlyRegular` → `Salary`/`Hourly`, the rest by name.
  `NonWageType` `Addition`, `CompanyContribution`, `Deduction` map directly;
  `Tax` has no "paid by", agency or tax: an `ExpenseAccountRef` means
  company-paid, none means withheld; Federal/State/Other and `TaxType` come
  from QuickBooks' standard names (`qbxml::payroll::tax_from_name`: "Federal
  Withholding", "Social Security …", "Medicare …" (+ "Addl"), "Federal
  Unemployment", "Advance Earned Income Credit"; a two-letter state code and a
  dash: Withholding/Income Tax, Unemployment, Disability, else Other); anything
  else is Other Tax / Other, with an Info note. `DirectDeposit` is skipped
  (Warning per item) and listed as the gap `PayrollItemNonWage (DirectDeposit)`.
  A re-import keeps what qbXML doesn't send (agency, its account number, rate,
  limit, tax tracking). Sweep deletes, or deactivates if used.
- **Paychecks and liability checks** are each one `GeneralDetailReportQueryRq`
  per sync: `GeneralDetailReportType Journal`, `ReportDateMacro All` (or
  `ReportPeriod` with the run's `txn_from`/`txn_to`), `ReportTxnTypeFilter/
  TxnTypeFilter` `Paycheck` or `PayrollLiabilityCheck`, `IncludeColumn` TxnID,
  TxnType, Date, RefNumber, Name, Memo, Account, PayrollItem, Quantity, Class,
  Debit, Credit, `ReportBasis Accrual`. Columns are found by each `ColDesc`'s
  `ColType` (now kept as `col_type` in the bridge-shaped report), else by
  QuickBooks' titles. `qbxml::journal::group` regroups `DataRow`s by TxnID
  (carrying the id, type, date and number down from a transaction's first row),
  and gives each transaction an edit sequence that is a digest of its rows
  (`journal:<fnv64>`): report rows have no `EditSequence`/`TimeModified`, so no
  watermark; every sync lists them all (one request) and skips the unchanged.
- **Rebuilding** (`qbxml::txns`): the bank row (no payroll item; a bank or credit
  card account, else other current asset; the credited one if several) is the
  header account, its name the header name, its credit the net pay (compared as
  `Total`). Paycheck rows with an item become `LineKind::Payroll` lines in the
  item's own sense (earnings: debit; withholdings: credit; a company item's
  expense debit and liability credit pair into one line, amount = the debit).
  Liability check rows with an item are `Payroll` lines (amount = debit); rows
  without one (penalties) are `Account` lines. Where the row's account isn't
  the item's (expense for earnings and company items, liability for
  withholdings and liability checks), `line.account_id` keeps it (the
  override). Quantity (hours) and class are kept; a row's memo becomes the
  line's description when it differs from the header's. Names, accounts (also
  `1000 · Checking` with account numbers on), classes and payroll items are
  resolved **by name** (`Resolver::account_named`, `entity_named`,
  `class_named`, `payroll_item`).
- **Tie check.** After saving, the postings LibreBooks made are compared, per
  account, with the Journal rows; any difference rolls the record back and is
  an Error issue naming each account ("QuickBooks -276.00, LibreBooks -90.00").
  Known cause: a company item whose liability row isn't the item's liability
  account (the second side can't be overridden).
- **Voids**: zero-amount rows with a `VOID:` memo, as elsewhere.
- **Not done / assumptions to check live**: that QuickBooks returns
  `ColType` and the `TxnID` column in this report; that `PayrollLiabilityCheck`
  is the report filter's spelling (the `TxnType` enum's); that voided paychecks
  appear with zero rows (else the census says "counted N but listed N-1");
  direct-deposit paychecks (net pay to a clearing liability) may not tie; the
  pay period (`period_start/end`) isn't in the report; lines have no
  `TxnLineID`, so their LibreBooks ids change when a paycheck is re-imported.

## Asks for the bridge (or the user)

1. `include_line_items=true` (and `include_linked_txns=true`) on list endpoints:
   would cut the first full import from ~8,100 requests to ~20.
2. Expose CreditCardCharge, CreditCardCredit, Transfer, VendorCredit,
   BillPaymentCreditCard, SalesTaxPaymentCheck, Paycheck, LiabilityCheck,
   InventoryAdjustment, ItemReceipt, Charge.
3. Expose `TxnDeletedQuery` / `ListDeletedQuery` so deletions are found without a
   full sweep.
4. A stable company-file id in `/company` (e.g. the file path or a GUID the bridge
   stores) so the source binding doesn't hang on EIN.
5. Report the qbXML element name (`ItemServiceRet`…) on generic `/items` rows.

## Field mapping (QBD → LibreBooks)

Everything a transaction carries that isn't listed here goes into `Txn.extra` /
`TxnLine.extra` verbatim (`TxnNumber`, `TemplateRef`, `FOB`, `Other`,
`LinkedTxn`…); list fields with no home are counted by name in
`SyncReport.unmapped_fields`. Each imported line keeps its `TxnLineID` in
`extra`, which re-imports use to keep LibreBooks line ids stable.

| QBD | LibreBooks | Notes |
| --- | --- | --- |
| `AccountRet.Name`, `ParentRef`, `Sublevel` | `Account.name`, `parent_id` (full name and level recomputed by the store) | parents imported first (sort by `Sublevel`) |
| `AccountType` | `AccountType::from_qbxml` | unknown type → skipped with reason |
| `AccountNumber`, `Desc`, `BankNumber` | `number`, `description`, `bank_account_number` | |
| `TaxLineInfoRet.TaxLineName` | `tax_line` | `TaxLineID` dropped (same thing as a code) |
| `CashFlowClassification` | `cash_flow_class` (`None` → unset) | |
| `SpecialAccountType` | `role`: AccountsReceivable, AccountsPayable, UndepositedFunds, OpeningBalanceEquity, RetainedEarnings, SalesTaxPayable, InventoryAssets→InventoryAsset, CostOfGoodsSold, PayrollLiabilities, PayrollExpenses, ReconciliationDifferences→ReconciliationDiscrepancies, Estimates, PurchaseOrders, SalesOrders | others noted; the company's own role accounts are adopted, not duplicated |
| `Balance`, `TotalBalance` | (parity only) | |
| Customer/Vendor/Employee/OtherName | `Entity` of that kind | jobs: `ParentRef`; vendors have no `FullName` (use `Name`) |
| `CompanyName`, `Salutation`, `First/Middle/LastName`, `JobTitle`, `Phone`, `AltPhone`, `Mobile`, `Fax`, `Email`, `Cc`, `Contact`, `AltContact`, `Notes`, `AccountNumber`, `CreditLimit` | same-named `Entity` fields (`Cc`→`cc_email`) | |
| `BillAddress` / `VendorAddress` / `EmployeeAddress` / `OtherNameAddress`, `ShipAddress` | `bill_address`, `ship_address` (`Addr1–5`→`lines`) | `…AddressBlock` ignored (derived) |
| `AdditionalContactRef` | Mobile/Main Phone/Alt. Phone/Fax/Main Email/CC Email/Website → fields; others → `custom_fields["Contact: …"]` | |
| `DataExtRet` (custom fields) | `custom_fields[DataExtName]` | |
| `TermsRef`, `SalesRepRef`, `SalesTaxCodeRef` | `terms_id`, `sales_rep_id`, `sales_tax_code_id` | tax codes created on first use |
| `CustomerTypeRef`, `VendorTypeRef`, `JobTypeRef` | `type_id`, `job_type_id` | type lists created on first use (hierarchical) |
| `ResaleNumber` / `VendorTaxIdent` | `tax_id` | |
| `NameOnCheck` (vendor), `PrintAs` (employee) | `print_as` | |
| `IsVendorEligibleFor1099` | `is_1099` | |
| `PrefillAccountRef` (first) | `default_expense_account_id` | |
| `JobStatus`, `JobStartDate`, `JobProjectedEndDate`, `JobEndDate`, `JobDesc` | job fields | |
| `HiredDate`, `ReleasedDate` | `hired_date`, `released_date` | SSN, birth date, gender, ethnicity, citizenship, veteran/disability status, emergency contacts, payroll info deliberately **not** imported |
| Items (generic `/items` + typed lists) | `Item` with `ItemType` | see the classifier in Findings |
| `SalesOrPurchase{Desc, Price/PricePercent, AccountRef}` | `sales_description`, `sales_price`/`is_percent`, `income_account_id` | one-sided item: its one account |
| `SalesAndPurchase{…}` | plus `has_purchase_info`, `purchase_*`, `expense_account_id`, `preferred_vendor_id` | |
| Inventory `COGSAccountRef`, `AssetAccountRef`, `ReorderPoint` | `expense_account_id`, `asset_account_id`, `reorder_point` | on hand / average cost come from LibreBooks' ledger |
| Discount `DiscountRate`/`DiscountRatePercent`, `AccountRef` | `sales_price` (+`is_percent`), `income_account_id` | |
| Group `ItemGroupLine`, `IsPrintItemsInGroup` | `components`, `print_components` | member-less groups skipped |
| Sales tax `TaxRate`, `TaxVendorRef`; group `ItemSalesTaxRef[]` | `tax_rate`, `tax_agency_id`; `components` | not listed by the bridge: created from `ItemSalesTaxRef` + `SalesTaxPercentage` on sales forms, owed to a placeholder agency vendor |
| `StdDueDays`/`StdDiscountDays`/`DiscountPct` | `TermsKind::Standard` | |
| `DayOfMonthDue`/`DueNextMonthDays`/`DiscountDayOfMonth` | `TermsKind::DateDriven` | |
| `PaymentMethodType` | `PaymentMethodKind` | |
| `SalesRep.Initial`, `SalesRepEntityRef` | `initials`, `entity_id` | |
| **Transactions** (all) `TxnDate`, `RefNumber`, `Memo`, `TimeCreated` | `date`, `number`, `memo`, `created_at` | |
| `ClassRef`, `TermsRef`, `DueDate`, `ShipDate`, `PONumber`, `SalesRepRef`, `IsToBePrinted`, `IsToBeEmailed`, `IsPending` | same-named `Txn` fields | |
| Check `AccountRef`, `PayeeEntityRef`, `Address`, `Amount` | `account_id`, `entity_id`, `bill_address`; `Amount` compared | |
| `ExpenseLineRet{AccountRef, Amount, Memo, CustomerRef, ClassRef, SalesTaxCodeRef, BillableStatus}` | `LineKind::Account` | |
| `ItemLineRet{ItemRef, Desc, Quantity, UnitOfMeasure, Cost, Amount, CustomerRef, ClassRef, BillableStatus}` | `LineKind::Item` (`Cost`→`rate`) | no item and no amount → `LineKind::Text` |
| `ItemGroupLineRet` / `…LineGroupRet` | group's line (amount 0, `TotalAmount` in extra) + members | unresolvable group → text line |
| Bill `VendorRef`, `APAccountRef`, `AmountDue`, `OpenAmount` | `entity_id`, `ar_ap_account_id`; compared | |
| Invoice/CreditMemo/SalesReceipt/Estimate `CustomerRef`, `ARAccountRef`, `CustomerMsgRef`, `ItemSalesTaxRef`, `CustomerSalesTaxCodeRef` | `entity_id`, `ar_ap_account_id`, `message`, `sales_tax_item_id`, `customer_tax_code_id` | `Subtotal`+`SalesTaxTotal` (or `TotalAmount`) and `SalesTaxTotal` compared with what LibreBooks computes |
| `…LineRet{Rate|RatePercent, ServiceDate, Other1, Other2}` | `rate` (+`rate_is_percent`), `service_date`, `other1/2` | |
| `BalanceRemaining` / `CreditRemaining` / `OpenAmount` / `UnusedPayment` | compared with the store's `open_balance` at the end of the sync | |
| SalesReceipt `DepositToAccountRef`, `PaymentMethodRef` | `account_id` (absent = Undeposited Funds), `payment_method_id` | |
| PurchaseOrder `VendorRef`, `VendorMsg`, `PurchaseOrderLineRet{Rate}` | `entity_id`, `message`, item lines | non-posting; `TotalAmount` kept as `amount` |
| JournalEntry `JournalDebitLine` / `JournalCreditLine{AccountRef, Amount, Memo, EntityRef, ClassRef, BillableStatus}`, `IsAdjustment` | `LineKind::Journal`, debit +, credit −, in `TxnLineID` order; `is_adjustment` | |
| ReceivePayment `CustomerRef`, `ARAccountRef`, `TotalAmount`, `PaymentMethodRef`, `DepositToAccountRef` | `entity_id`, `ar_ap_account_id`, `amount`, `payment_method_id`, `account_id` | `CreditCardTxnInfo` not imported |
| `AppliedToTxnRet{TxnID, TxnType, Amount, DiscountAmount, DiscountAccountRef, DiscountClassRef}` | `Application{target, amount, discount, discount_account_id, discount_class_id}` | target not importable → reported, payment imported unapplied |
| `AppliedToTxnRet.LinkedTxn` of type CreditMemo (VendorCredit for bill payments) | credit-only `Application{credit_txn_id, credit_amount}` | de-duplicated across payments; other types ignored |
| BillPaymentCheck `PayeeEntityRef`, `APAccountRef`, `BankAccountRef`, `Amount`, `Address` | `entity_id`, `ar_ap_account_id`, `account_id`, `amount`, `bill_address` | |
| Deposit `DepositToAccountRef`, `DepositTotal` | `account_id`; compared | |
| `DepositLineRet{TxnID, TxnType, AccountRef, EntityRef, Memo, CheckNumber, PaymentMethodRef, ClassRef, Amount}` | `LineKind::DepositLine` (`TxnID`→`linked_txn_id`) | unresolvable `TxnID` kept in the line's extra |
| `CashBackInfoRet{AccountRef, Memo, Amount}` | `LineKind::CashBack` | |
| TimeTracking `EntityRef`, `CustomerRef`, `ItemServiceRef`, `Duration`, `Notes`, `BillableStatus`, `PayrollItemWageRef` | `entity_id`; one line: `entity_id`, `item_id`, `quantity` (hours), `description`, `billable`; wage item + raw duration in extra | |
| Memo `VOID:` with zero amounts | `is_void` | QBD has no void flag |
| `CompanyRet` | `CompanyInfo` (name, legal name, addresses, phone, email, website, EIN, fiscal/tax year start, tax form) | |
| `PreferencesRet` | `Preferences` (account numbers, class tracking, JE numbering, estimates, progress invoicing, multi-currency, inventory, auto-apply, report basis, sales tax on/cash) | |

## Transports (2026-10-20, worktree `agent-a4dda2723616ac2bb`)

Three ways to read QuickBooks Desktop, all feeding the one `QbdSource` →
normaliser → `sync`/`parity` pipeline. Design decisions (don't re-ask):

- **One qbXML source for two transports.** `qbxml::request` builds `…QueryRq`
  documents from the same `ListQuery`/`ReportQuery` the bridge client takes;
  `source::QbxmlSource<T: QbxmlTransport>` implements `QbdSource` over any
  "send a qbXML document, get the response" transport: the Web Connector queue
  (`qbwc::Queue`) and the SDK's COM session (`sdk`, Windows only). Lists of
  transactions ask for `IncludeLineItems`/`IncludeLinkedTxns`, so one page
  replaces hundreds of bridge GETs; `get` is served from that cache.
- **Read-only at one choke point.** `QbxmlSource::exchange` refuses any
  document whose `QBXMLMsgsRq` children aren't `…QueryRq` (`request::check_read_only`),
  and a source-scan test keeps `Add`/`Mod`/`Del`/`Void` request names out of the
  crate. The `.qwc` also sets `IsReadOnly`, so QuickBooks grants read-only access.
- **`BridgeError` is now `QbdError`** with qbXML status errors (`Qbxml`),
  transport session failures (`Session`) and `Unsupported` added; the trait is
  unchanged otherwise.
- **QBWC inverts the flow** (QuickBooks polls us). The sync runs as a server task
  against a `QueuedSource`; each `list`/`get` enqueues one document and awaits a
  oneshot. The SOAP handler (`/qbwc`, no cookie auth, outside `/api/v1` and
  outside the Cloudflare Access check, since the Web Connector can't sign in)
  pops requests in `sendRequestXML` and completes them in `receiveResponseXML`.
  Idle rules: `sendRequestXML` waits up to `poll_wait` for the engine's next
  request; if the engine is busy locally it sends a `HostQueryRq` heartbeat; if
  the engine finished, it returns `""` (and `getLastError` says `NoOp`).
  `receiveResponseXML` waits briefly for the next request or the finish, so the
  normal ending is `100` → `closeConnection`. A queued request the Web Connector
  doesn't collect within `wait_for_poll` (default 30 min) closes the queue and
  the sync aborts cleanly (`SyncReport.aborted`). Only one job (sync or parity)
  per company at a time; `authenticate` answers `none` when nothing is queued.
- **Credentials.** The QBWC password is a secret `qbd.<company id>.qbwc-password`
  (set or generated through `POST …/qbwc/password`, compared in constant time,
  never returned after generation). The bridge key is `secret:qbd.<company id>.bridge-key`.
  Per-company settings (`qbd.import` JSON in the company file) hold the
  transport, bridge URL, QBWC user name, app URL, schedule and the company file
  path for QBWC/SDK.
- **Parity is a job too** (`POST …/parity`, read with `GET …/parity`), because
  over QBWC it can only run when QuickBooks polls. `GET …/status|parity?wait=N`
  long-polls up to N seconds so a bridge run can be read in one call.

## Setting up each transport (for the user)

**Bridge** (as before): `PUT /c/:id/import/qbd` with
`{ transport: "bridge", bridge: { url: "http://10.255.0.18:8743" }, bridge_key: "…" }`
(the key goes to the secret store), or from a shell
`librebooks import qbd --company <id> --bridge-url … --key-file Receipts/.env --save`;
after `--save`, `librebooks import qbd --company <id>` alone is enough.

**Web Connector** (no software beside QuickBooks; the server can be anywhere):

1. LibreBooks must be reachable over **HTTPS** from the QuickBooks machine (the
   Web Connector refuses a plain-HTTP `AppURL` unless the host is `localhost`):
   the Cloudflare tunnel hostname, or an HTTPS proxy on the LAN. If the hostname
   is behind Cloudflare Access, add a *bypass* policy for the path `/qbwc` (the
   Web Connector can't log in to Access; the endpoint has its own password).
2. In LibreBooks (admin): `PUT /c/:id/import/qbd` with
   `{ transport: "qbwc", qbwc: { user_name: "librebooks-…", run_every_minutes: 60 } }`
   (`app_url` only if the public URL isn't in the server settings or the
   tunnel), then `POST /c/:id/import/qbd/qbwc/password` with no body and copy
   the generated password (shown once), then download
   `GET /c/:id/import/qbd/qbwc.qwc`. Or from a shell on the server:
   `librebooks import qbwc-password --company <id> --generate` and
   `librebooks import qwc --company <id> --url https://books.example.com --out librebooks.qwc`.
3. On **cad-3**, with the company open in QuickBooks: open the `.qwc`
   (double-click, or *File › Update Web Services › Add an Application*).
   QuickBooks asks whether to allow "LibreBooks (Company)" access: choose
   **Yes, always; allow access even if QuickBooks is not running** only if
   you want scheduled runs while QuickBooks is closed (it then needs the
   company file path: `company_file` in the settings); the `.qwc` asks for
   **read-only** access, so that's what QuickBooks grants. Leave "allow this
   application to access personal data" unticked. Then type the password into
   the Web Connector's *Password* box once (it offers to remember it) and tick
   the connection's checkbox.
4. Start a sync (`POST /c/:id/import/qbd/sync`, or the UI) and click
   **Update Selected** in the Web Connector (or wait for its schedule). The
   Web Connector shows the percentage LibreBooks reports; `GET …/status`
   shows the same progress. The run ends at 100 %; the report is in
   `last_sync`. Parity: `POST …/parity`, then *Update Selected* again.
5. A sync that nobody collects within two hours (`QueueConfig.first_poll_wait`)
   or a session that stalls for ten minutes ends with `aborted` in the report;
   start it again when the Web Connector is running.

**SDK** (LibreBooks on the QuickBooks machine, Windows; the desktop app's
local mode, or `librebooks serve`/`import qbd` on cad-3):

1. QuickBooks must be running with the company open (or `company_file` set so
   the SDK can open it; `file_mode` picks single/multi-user).
2. `PUT /c/:id/import/qbd` with `{ transport: "sdk" }`, then `POST …/sync`; or
   `librebooks import qbd --company <id> --transport sdk`.
3. The first time, QuickBooks shows *An application without a certificate is
   requesting access* for "LibreBooks": choose **Yes, always**. The choice is
   kept under *Edit › Preferences › Integrated Applications*. The dialog needs
   a desktop session: authorise once from the desktop app or a terminal; a
   service running under the same user inherits it.
   **Read-only is enforced by QuickBooks too** (2026-10-25): before
   `BeginSession` the session sets `AuthPreferences.PutIsReadOnly(true)` and
   `PutPersonalDataPref(pdpNotNeeded = 3)`, so the dialog offers read-only
   access only; after it, `WasAuthPreferencesObeyed(ticket)` must be true or
   the session closes before any request (an app authorised earlier with more
   access must be removed from Integrated Applications first). LibreBooks' own
   queries-only check stays as the second lock.
   **`AuthPreferences` is the request processor's own object** (same COM
   identity, seen on cad-3): query it for `IAuthPreferences`
   (`4277578a-9687-4ebc-8586-1ca4759b17c3`) and resolve names on that interface.
   Without the query, the processor's `IDispatch` doesn't know the names
   (`DISP_E_UNKNOWNNAME`), and never call by bare DISPID: the processor's 3 is
   `CloseConnection`. On the interface, `PutIsReadOnly` resolves and
   `BeginSession` doesn't, which proves the query works.
   **The ProgID is `QBXMLRP2.RequestProcessor`** (also `.2`), mapping to the
   coclass `RequestProcessor3`. `QBXMLRP2.RequestProcessor2` doesn't exist:
   the first live run died on it with `Invalid class string (0x800401F3)`
   (2026-10-28 4:40 PM PDT, 23:40Z). A 64-bit `QBXMLRP2.dll` is registered
   beside the 32-bit one, so a 64-bit build can create the processor, **but it
   can't reach QuickBooks**: see the next note.
   **The SDK only works from a 32-bit process** (found 2026-10-30, QuickBooks
   2021 on cad-3). The 64-bit build passed `OpenConnection2` and the
   `AuthPreferences` calls, then `BeginSession` failed with
   `Could not start QuickBooks (0x80040408)`. QuickBooks' own log
   (`C:\ProgramData\Intuit\QuickBooks\qbsdklog.txt`, 1:26 PM PDT, 20:26Z) gives
   the cause: `Could not find or create an instance of QuickBooks using
   InstanceFinder hr = 80040154`, with integrity level 2000, so elevation
   wasn't it. `QBInstanceFinder` classes create from a 32-bit process and fail
   from a 64-bit one (`{D20F1B09-…}` and `{1B3FC869-…}`, same machine, same
   minute). The 64-bit failure is `0x800700C1`, not a valid Win32 application:
   Intuit's 64-bit folder (`C:\Program Files\Common Files\Intuit\QuickBooks`,
   2026-02-25) holds a real x64 `QBXMLRP2.dll` v32.13 and x64 `QBFC16/17.dll`,
   but its `QBInstanceFinder.dll` v17.0D R5 is **x86**. That fits Intuit's
   docs (read 2026-10-30): QuickBooks went 64-bit with 2022, and the docs say
   the 64-bit SDK is for 2022 and above. Intuit's forum has a developer
   reporting the same failure against anything older than 2022, though one
   Intuit reply there claimed 2002 and later; the live result here settles it
   for 2021. The other way round is supported: Intuit says existing 32-bit SDK
   apps keep working with QuickBooks 2022, so the 32-bit helper should cover
   every version (not yet tried against 2022 or later). QuickBooks 2021 itself is
   32-bit (`QBW32.EXE`). The QB Bridge works because its Python is 32-bit. When the SDK
   fails, that log is the first place to look: the error QuickBooks returns
   (`Could not start QuickBooks`) says nothing of this.
   **Two routes, direct first** (built 2026-10-30, `crates/lb-qbsdk`). The COM
   session lives in that small crate, which both routes run, so the read-only
   request, the `WasAuthPreferencesObeyed` check and the queries-only check
   can't differ between them. `SdkSession::open` tries it in-process; only if
   that can't reach QuickBooks (`0x80040408` or `0x80040154`) and the build is
   64-bit does it start `librebooks-qbsdk.exe` from beside the binary and relay
   over its stdin/stdout (`lb_qbsdk::wire`). A refusal isn't retried. Closing
   stdin ends the helper's session, so it can't outlive the app. The crate
   stays free of `lb-store` and TLS: on `i686-pc-windows-msvc` the full app
   needs NASM for `aws-lc-sys` (`NASM command not found`), the helper doesn't.
   **Run it from the desktop session**, not over SSH: the SDK reaches the
   QuickBooks in the same Windows login session (the QB Bridge runs in session
   2 for this reason); SSH lands in a different session.
4. `sdk_available` in `GET …/import/qbd` says whether the build has it
   (Windows, feature `qbsdk`, on by default); elsewhere `POST …/sync` is
   501 `unsupported`.

## Web Connector (QBWC) transport: how it works

The QuickBooks Web Connector ships free with QBD and polls a SOAP web service;
LibreBooks is that service (`/qbwc`, built 2026-10-20), which removes the
dependency on the QB Bridge. The original sketch, kept because it still
describes the protocol:

- **`.qwc` file** (the user opens it in QBWC once): `AppName` "LibreBooks",
  `AppURL` `https://<host>/qbwc` (QBWC requires HTTPS except for `localhost`),
  `AppSupport` URL, `UserName`, `OwnerID` and `FileID` (GUIDs LibreBooks mints and
  keeps per company), `QBType` `QBFS`, `Scheduler` `RunEveryNMinutes`,
  `IsReadOnly` **true** (QBWC then asks QBD for read-only access, a second
  guarantee on top of LibreBooks only sending queries).
- **SOAP methods** (namespace `http://developer.intuit.com/`):
  - `serverVersion` → LibreBooks' version; `clientVersion(strVersion)` → `""`
    (or `W:`/`E:` to warn/refuse old QBWC).
  - `authenticate(strUserName, strPassword)` → `[ticket, ""]` (use the company
    file QBD has open) or `[ticket, "none"]` (nothing to do) / `"nvu"` (bad
    credentials). The password is a per-company token LibreBooks generates.
  - `sendRequestXML(ticket, strHCPResponse, strCompanyFileName, qbXMLCountry,
    qbXMLMajorVers, qbXMLMinorVers)` → the next qbXML request: the same queries
    the bridge client makes (`AccountQueryRq` with `ActiveStatus All`,
    `…QueryRq iterator="Start"` with `MaxReturned`, `FromModifiedDate` = the
    watermark, `IncludeLineItems true`, `IncludeLinkedTxns true`, `OwnerID 0` for
    custom fields). The first call's `strHCPResponse` carries `HostQueryRs`,
    `CompanyQueryRs` and `PreferencesQueryRs`.
  - `receiveResponseXML(ticket, response, hresult, message)` → percent done
    (0–100), or negative on error. Parse with `qbxml::xml::parse_response`, feed
    each `…Ret` to the same normaliser, continue the iterator with
    `iterator="Continue" iteratorID=…` while `iteratorRemainingCount > 0`.
  - `getLastError(ticket)` → message for QBWC's log; `connectionError(ticket,
    hresult, message)` → `"done"`; `closeConnection(ticket)` → summary text.
- The engine didn't need to become a state machine after all: the queue
  (`qbwc::queue`) parks each `QbdSource` call until the Web Connector collects
  and answers it, so the same `sync`/`parity` run on every transport.
- What QBWC gains over the bridge: `IncludeLineItems` on queries (one request
  per page instead of one per transaction), every transaction type
  (CreditCardCharge, Transfer, VendorCredit…), `TxnDeletedQuery`, the item
  element names, sales tax items and codes.
- **Never** send `…AddRq`/`…ModRq`/`…DelRq`: `qbxml::request` can only build
  `…QueryRq`, `QbxmlSource::send` refuses anything else before it reaches a
  transport, and `read_only.rs` scans the sources for write request names.

## Findings / gotchas (transports, 2026-10-20)

- **qbXML element order is a schema sequence.** An element out of order (or one
  a query doesn't accept) fails the whole request with status 0x80040400
  "QuickBooks found an error when parsing the provided XML text stream". The
  builder follows the 13.0 OSR; `capabilities()` is conservative
  (`IncludeLinkedTxns` only on Invoice, CreditMemo, Estimate, PurchaseOrder,
  Bill, Check; `OwnerID` only where custom fields exist; none of either on
  TimeTracking). Unverified against a live QuickBooks until the parent session
  runs it.
- **No `MaxReturned` means everything** in qbXML (unlike the bridge's 100), so
  lists that can't iterate are asked whole; iterator pages are 200 rows
  (`source::DEFAULT_PAGE_SIZE`), smaller than the bridge's 500 because each row
  carries its lines.
- **qbXML's `ItemQueryRq` names item types** (`ItemOtherChargeRet`…): the
  source keeps the element name under `__ret_element` and the engine uses it,
  skipping the typed lists; the bridge path is unchanged.
- **Reports**: `GeneralSummaryReportQueryRq` → `ReportRet` whose `ReportData`
  rows are converted to the bridge's `{type,label,values}` rows in order
  (`qbxml::xml` special-cases `ReportData` so the order survives the
  one-or-many grouping). The parity check reads either shape identically.
- **The Web Connector's loop** ends on `receiveResponseXML` = 100 or an empty
  `sendRequestXML`; after the latter it calls `getLastError`, where `NoOp` means
  "that was fine". LibreBooks waits briefly after each answer so the normal
  ending is 100 → `closeConnection`. 0 % is never reported (the Web Connector
  treats it oddly), nor 100 before the engine is done.
- **Cloudflare Access would block the Web Connector** (no `Cf-Access-Jwt-Assertion`),
  so `/qbwc` is mounted outside the Access middleware; a bypass policy for the
  path is still needed on Cloudflare's side.
- **Windows `VARIANT` in `windows` 0.62** is the raw union (the friendly
  `windows_core::VARIANT` is gone); `sdk::com` builds `VT_BSTR`/`VT_I4` variants
  by hand and clears them with `VariantClear`. `unsafe_code` is `deny` for the
  workspace; the `com` module is the one `#![allow(unsafe_code)]`.
- **A sync whose first question is never answered** (`CompanyQueryRq` when the
  Web Connector never polls) fails outright with `SyncError::Bridge(Timeout)`
  rather than producing a report; the server records it as `last_error`.

## Known gaps and limitations

- **Sales tax can't be overridden.** LibreBooks computes sales tax from the tax
  item's rate; QBD stores the amount. If a company's rate changed over time, or
  a code's taxability was guessed wrong (codes come from transactions, taxable
  only if QBD's preferences or the name `Tax` say so), the invoice total differs
  and the sync reports a `SalesTax`/`Total` mismatch. Fix belongs in lb-core: an
  optional stored sales tax amount on `Txn`. (This company has sales tax off.)
- **Inventory COGS** uses LibreBooks' average cost at save time, and transactions
  import type by type, so sales can be costed before the purchases that set the
  cost. Needs an lb-store "repost inventory" pass. (This company has no
  inventory.) COGS per transaction isn't compared: the bridge doesn't give it.
- **Cash-basis parity** waits for lb-reports' cash-basis engine.
- **Per-customer/vendor balance parity** (the bridge lists `Balance` on names)
  isn't done yet; account and trial balance parity are.
- Open balances are compared only for transactions imported in that run.
- lb-store keeps customer, vendor and job types in one namespace; a type name used
  in two of those lists is linked only in the first (reported).
- A deliberately skipped record (QBD's member-less reimbursable group) is listed
  and skipped again on each sync at the watermark boundary (no extra request).
- Payroll over the bridge: wage items only (no non-wage list, no paychecks);
  over qbXML see "Payroll over qbXML" for what's assumed and not yet seen live.
- Web Connector and SDK transports are untested against a real QuickBooks
  (this machine has none): the fake QuickBooks mirrors the OSR, not QBD's
  quirks. First live run: a light `txn_limit` sync, then compare the report
  with a bridge run of the same options.
- The SDK transport has no automated test of the COM calls (nothing to call
  here); the request/response path is tested through the shared source.
- `/qbwc` sign-in failures are rate limited per client address with lb-auth's
  limiter (20 in 10 minutes, then "nvu" regardless of the password); the key
  is the peer address, or the forwarded one behind the tunnel.

## Progress log

- [x] Probe the bridge (≈58 GETs).
- [x] Client, normaliser, sync, parity, XML converter, tests (60 tests: 34 unit,
      26 integration incl. a mock bridge over HTTP). Clippy pedantic clean.
- [x] Live smoke test, 2026-10-19 (`tests/qbd/live.rs`, 47 GETs, into an
      in-memory company, at most 3 of each transaction type): **0 errors**. Every
      list imported in full (160 accounts with the 5 role accounts adopted, 370
      vendors, 95 customers/jobs, 30 items with the reimbursable group skipped as
      designed, 7 terms, 9 payment methods incl. the ListIDs shared with terms).
      Sampled transactions imported with no total or sales-tax mismatch; the only
      warnings/mismatches were links to records outside the 3-per-type sample
      (payments of invoices not sampled, a deposit of an unsampled payment, open
      balances depending on them), which is what a full import resolves. Unmapped
      list fields seen: `Employee.EmployeeType`, `.KeyEmployee`,
      `.PartOrFullTime`. Parity on the sample is meaningless (most transactions
      not imported) but ran end to end against the live account list and trial
      balance.
- [x] First full import with the user (parent session), through the bridge:
      see `plans/librebooks.md` (0 failures, 145/159 accounts exact; the rest
      are bridge gaps the Web Connector transport removes).
- [x] Transports (2026-10-20): `QbxmlSource` + `qbxml::request`/`report`, the
      Web Connector queue, session, SOAP and `.qwc`, the SDK over COM
      (`548bef9`); server settings, jobs, routes and `/qbwc`, the CLI
      (`1f8fa94`). lb-qbd 57 unit + 34 integration tests, lb-server 36 incl.
      the fake Web Connector; clippy pedantic clean.
- [ ] Live: add the `.qwc` on cad-3 and run a limited sync over the Web
      Connector; confirm the capability table; then a full sync and parity,
      which should close the bridge gaps (card charges, transfers…).
- [x] 32-bit helper, direct first (2026-10-30): `crates/lb-qbsdk`; CI builds it
      for i686 on Windows; releases ship it beside `librebooks.exe` and in the
      desktop installer (`tauri.qbsdk.conf.json`; the release path hasn't run).
- [x] Live: the SDK transport on cad-3 through the helper, 2026-10-31 12:53 PM PDT
      (19:53Z), `--limit 5`: 26 requests in 6 s, 0 failed, every list complete
      (160 accounts, 370 vendors, 95 customers, 30 items). All 8 mismatches and 8
      of the 10 issues are the sample's own (payments of invoices outside the 5).
      `0x80040527` "feature not enabled" lines in `qbsdklog.txt` on employees,
      items, journals and invoice lines are QuickBooks' own: every request still
      answered OK and no total or tax differed, so nothing we read was lost.
- [x] Import the types the bridge never had (2026-10-31): the live run showed the
      SDK transport was asking only the bridge's 13 transaction types, so the 14
      gaps would not have closed. Nine types added, plus the census, and the
      bridge skips what it can't serve. See "Beyond the bridge". Built against
      Intuit's schema and the fake QuickBooks; **not yet seen live**.
- [x] Live: limited run with the new types, 2026-10-31 4:01 PM PDT (23:01Z): 44
      requests in 18 s, 0 failed. Census: Check 6174, CreditCardCharge 37,
      CreditCardCredit 1, CreditMemo 22, Deposit 605, Invoice 617, JournalEntry
      186, ReceivePayment 501. **No paychecks, liability checks, transfers,
      bills, builds or card refunds**, so nothing this company holds is out of
      reach and the payroll work isn't needed for it. Found two things, fixed:
      `SalesTaxPaymentCheckQueryRq` answers 3250 "feature not enabled" with sales
      tax off (now means "none"), and the CLI made a new company on every run
      (now it carries on with the one bound to that QuickBooks).
- [x] Live: the first full import, 2026-10-31 4:40-4:41 PM PDT (23:40-23:41Z), on
      top of the 5-of-each sample: 105 s, 82 requests, 0 failed, every census
      count matched its list. **Parity 159/159 accounts, total difference 0.00,
      trial balance 68/68** (the bridge managed 145/159). `librebooks check`: ok.
      Two open-balance mismatches, both on payments the sample run had imported
      without their invoices: `apply_credits` spent their "unused" cash on other
      invoices, then the full run applied them for real. Cash was never touched.
      Fixed: credits aren't applied on a limited run.
- [x] Live: a clean full import into a fresh company,
      `01a19461-11e4-7176-bd73-b74c75422637`, 2026-10-31 4:54 PM PDT (23:54Z): 107 s,
      0 failed, **0 mismatches**, 159/159 accounts, 0.00 difference, trial balance
      68/68. The sampled companies `01a19385-...` and `01a19431-...` remain in
      `data`, undeleted, until the user decides about them.
- [x] Live: the first update, 2026-11-02 10:56-10:58 AM PST (18:56-18:58Z), after
      the accountant's edits, with `--sweep`: 95 s, 0 failed, 0 mismatches, 159/159,
      68/68. 16 checks, 2 invoices, 4 deposits and 3 payments created; 1 deleted
      check swept. It ran against `books`, a data folder holding only the clean
      company, which is the one to use from now on.
- [x] Quieter CLI: normal messages on stdout (PowerShell shows anything on stderr
      as an error once `2>&1` is used), the 32-bit fallback at debug level, no
      `0/0` lines, and a `deleted` column. A company's first import saves its
      transport, so the server's Sync button carries on the same way.
- [ ] **Current:** Live: the desktop app on cad-3, the "LibreBooks" desktop
      shortcut, from `%LOCALAPPDATA%\LibreBooks-dogfood\app` (`cargo tauri build
      --no-bundle --config tauri.qbsdk.conf.json`, with the helper beside it; no
      installer, nothing tagged yet). `settings.json` points it at `books`. Local
      mode needs no sign-in. Set Connection to SDK by hand (the company predates
      the save above), then Sync and sweep deletions: the GUI's first live test.
      Its window can't be tested over SSH: it stops at the webview with
      `0x80070578 Invalid window handle`, because that session has no desktop.
      `serve` remains the fallback, in the desktop session (a service can't reach
      the SDK), never on the same folder at once. The accountant's reactions go in
      a plan of their own. The first build (2026-11-02 2:14 PM PST) opened to a
      white window: Tauri's `freezePrototype` broke dayjs (`838313f`, see
      `plans/desktop.md` Findings). Rebuilt with the fix and the "LB" icon into
      `target/desktop` (a separate target dir, so the CLI's
      `target/release/librebooks.exe` isn't overwritten) and deployed
      2026-11-03 12:56 AM PST (08:56Z), hash 9EDC70BE…; the previous exe is
      `LibreBooks.prev.exe`. Not yet opened by anyone.
- [x] Payroll over qbXML (2026-11-09 2:27 PM PST, 22:27Z): payroll items
      (wage, non-wage), paychecks and liability checks from the Journal report,
      the tie check, the fake QuickBooks' Journal, a month of payroll fixtures
      (`lb_qbd::testing::payroll`). lb-qbd 79 unit + 54 integration tests;
      clippy pedantic clean. **Not seen live.**
- [ ] For other companies: `BuildAssembly` (its record has no amounts; waits
      for inventory reposting), `ARRefundCreditCard` (needs a LibreBooks type);
      a first live run of the payroll route on a company that has paychecks.

## Open questions for the user

1. ~~Ask the bridge for `include_line_items` on lists?~~ Moot since 2026-10-31:
   the SDK has lines in its lists and reaches every type, so the bridge needs
   nothing more for the import.
2. ~~How should the Windows app reach the 32-bit SDK?~~ Answered 2026-10-30:
   direct first, and a small 32-bit helper only if that can't reach QuickBooks
   (see the SDK steps). Rejected: a whole 32-bit Windows build (caps memory for
   everyone to serve one transport) and a registry DCOM surrogate (`dllhost` is
   the same helper, but needs a machine change per install).
3. ~~Run the first full import during off-hours?~~ Moot since 2026-10-31: over the
   SDK it is 105 seconds, not 45 minutes.

## Things not to do

- Never call anything but GET on the bridge.
- Never commit anything from `data/probe/` or any real names/amounts; fixtures are
  synthetic.
- Don't run a full sync of the live company from this crate's work; the parent
  session runs the first full import with the user.
- Never point a test at a real Web Connector or SDK: the fake QuickBooks is
  the only QuickBooks the tests may talk to (an SDK test on a machine with
  QuickBooks installed would open the user's company).
