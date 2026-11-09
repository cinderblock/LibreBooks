//! A QuickBooks that speaks qbXML: the fixtures served the way QuickBooks
//! itself answers `…QueryRq` documents, so the Web Connector and SDK transports
//! can be tested end to end (and the fake Web Connector client in the server's
//! tests has a QuickBooks to run the requests in).
//!
//! It mirrors what matters about QuickBooks: iterators (`Start` / `Continue`,
//! `iteratorRemainingCount`, the same `iteratorID` on every page), `MaxReturned`
//! (and *everything* when it's absent), `IncludeLineItems` (lines are left out
//! without it), `ActiveStatus`, `FromModifiedDate`, `TxnDateRangeFilter`, one
//! record by `ListID`/`TxnID` (3120 when it doesn't exist), status 1 for "no
//! match", typed item elements, and reports as `ReportRet`. Paychecks and
//! liability checks, which QuickBooks can only report, are served as the general
//! detail Journal report (the columns asked for, the transaction types and dates
//! filtered, each transaction's own columns on its first row only, a total row
//! after each), and that request's elements are checked against the schema's
//! order. Failures can be injected per request type.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;

use lb_core::{ItemType, Money};
use quick_xml::escape::escape;
use serde_json::{Value, json};

use super::{FixtureSource, ITEM_TYPE_KEY, is_detail_key, lock};
use crate::client::{Active, ListQuery, QbdError};
use crate::entity::QbdEntity;
use crate::qbxml::lists::classify_item;
use crate::qbxml::request::{self, Request};
use crate::qbxml::xml::{Node, parse_tree, to_xml};
use crate::qbxml::{report, xml};
use crate::source::QbxmlTransport;

/// A failure to inject: this status on every request of one kind.
#[derive(Clone, Debug)]
struct Failure {
    code: i64,
    message: String,
}

/// The rows an iterator hasn't handed out yet.
#[derive(Debug)]
struct OpenIterator {
    rest: Vec<Value>,
}

#[derive(Debug)]
pub struct FakeQuickBooks {
    fixtures: FixtureSource,
    iterators: Mutex<HashMap<String, OpenIterator>>,
    failures: Mutex<HashMap<String, Failure>>,
    requests: Mutex<Vec<String>>,
    next_iterator: Mutex<u32>,
}

/// The qbXML element for an item record: the fixture's type marker, else the
/// shape (as the normaliser classifies it).
pub fn item_ret_element(v: &Value) -> &'static str {
    let hinted = match v.get(ITEM_TYPE_KEY).and_then(Value::as_str) {
        Some("Service") => Some(ItemType::Service),
        Some("NonInventory") => Some(ItemType::NonInventory),
        Some("Inventory") => Some(ItemType::Inventory),
        _ => None,
    };
    match classify_item(v, hinted) {
        ItemType::Service => "ItemServiceRet",
        ItemType::Inventory => "ItemInventoryRet",
        ItemType::InventoryAssembly => "ItemInventoryAssemblyRet",
        ItemType::NonInventory => "ItemNonInventoryRet",
        ItemType::OtherCharge => "ItemOtherChargeRet",
        ItemType::Subtotal => "ItemSubtotalRet",
        ItemType::Group => "ItemGroupRet",
        ItemType::Discount => "ItemDiscountRet",
        ItemType::Payment => "ItemPaymentRet",
        ItemType::SalesTax => "ItemSalesTaxRet",
        ItemType::SalesTaxGroup => "ItemSalesTaxGroupRet",
        ItemType::FixedAsset => "ItemFixedAssetRet",
    }
}

fn ret_element(entity: QbdEntity, v: &Value) -> &'static str {
    match entity {
        QbdEntity::Item => item_ret_element(v),
        QbdEntity::Terms if v.get("DayOfMonthDue").is_some() => "DateDrivenTermsRet",
        other => other.ret_element(),
    }
}

/// `TrialBalance` → `trial-balance`.
fn kebab(name: &str) -> String {
    let mut out = String::new();
    for (i, c) in name.chars().enumerate() {
        if c.is_ascii_uppercase() {
            if i > 0 {
                out.push('-');
            }
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

struct Rs {
    name: String,
    request_id: Option<String>,
    status: (i64, &'static str, String),
    iterator: Option<(usize, String)>,
    body: String,
}

impl Rs {
    fn ok(name: &str, request_id: Option<String>) -> Rs {
        Rs {
            name: name.to_owned(),
            request_id,
            status: (0, "Info", "Status OK".into()),
            iterator: None,
            body: String::new(),
        }
    }

    fn error(name: &str, request_id: Option<String>, code: i64, message: impl Into<String>) -> Rs {
        Rs {
            name: name.to_owned(),
            request_id,
            status: (code, "Error", message.into()),
            iterator: None,
            body: String::new(),
        }
    }

    fn render(&self, out: &mut String) {
        out.push('<');
        out.push_str(&self.name);
        if let Some(id) = &self.request_id {
            out.push_str(&format!(" requestID=\"{}\"", escape(id.as_str())));
        }
        out.push_str(&format!(
            " statusCode=\"{}\" statusSeverity=\"{}\" statusMessage=\"{}\"",
            self.status.0,
            self.status.1,
            escape(self.status.2.as_str())
        ));
        if let Some((remaining, id)) = &self.iterator {
            out.push_str(&format!(
                " iteratorRemainingCount=\"{remaining}\" iteratorID=\"{}\"",
                escape(id.as_str())
            ));
        }
        if self.body.is_empty() {
            out.push_str(" />");
        } else {
            out.push('>');
            out.push_str(&self.body);
            out.push_str("</");
            out.push_str(&self.name);
            out.push('>');
        }
    }
}

impl FakeQuickBooks {
    pub fn new(fixtures: FixtureSource) -> FakeQuickBooks {
        FakeQuickBooks {
            fixtures,
            iterators: Mutex::new(HashMap::new()),
            failures: Mutex::new(HashMap::new()),
            requests: Mutex::new(Vec::new()),
            next_iterator: Mutex::new(0),
        }
    }

    pub fn fixtures(&self) -> &FixtureSource {
        &self.fixtures
    }

    /// Make every `query_name` request (`CheckQueryRq`) fail with this status.
    pub fn fail(&self, query_name: &str, code: i64, message: &str) {
        lock(&self.failures).insert(
            query_name.to_owned(),
            Failure {
                code,
                message: message.to_owned(),
            },
        );
    }

    pub fn clear_failure(&self, query_name: &str) {
        lock(&self.failures).remove(query_name);
    }

    /// Every request element name received, in order.
    pub fn requests(&self) -> Vec<String> {
        lock(&self.requests).clone()
    }

    pub fn open_iterators(&self) -> usize {
        lock(&self.iterators).len()
    }

    /// Answer a whole qbXML document.
    pub fn answer(&self, request_xml: &str) -> String {
        let mut out = String::from("<?xml version=\"1.0\" ?><QBXML><QBXMLMsgsRs>");
        match parse_tree(request_xml) {
            Ok(root) if root.name == "QBXML" => {
                for msgs in &root.children {
                    for rq in &msgs.children {
                        lock(&self.requests).push(rq.name.clone());
                        self.one(rq).render(&mut out);
                    }
                }
            }
            _ => {
                // What QuickBooks does with a document it can't parse.
                Rs::error(
                    "QBXMLMsgsRs",
                    None,
                    0x8004_0400,
                    "QuickBooks found an error when parsing the provided XML text stream.",
                )
                .render(&mut out);
            }
        }
        out.push_str("</QBXMLMsgsRs></QBXML>");
        out
    }

    fn one(&self, rq: &Node) -> Rs {
        let attr = |k: &str| {
            rq.attrs
                .iter()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v.clone())
        };
        let request_id = attr("requestID");
        let rs_name = format!("{}Rs", rq.name.trim_end_matches("Rq"));
        if let Some(f) = lock(&self.failures).get(&rq.name) {
            return Rs::error(&rs_name, request_id, f.code, f.message.clone());
        }
        let param = |name: &str| rq.child(name).map(|n| n.text.clone());
        match rq.name.as_str() {
            "HostQueryRq" => {
                let mut rs = Rs::ok(&rs_name, request_id);
                rs.body = "<HostRet><ProductName>QuickBooks Desktop (fake)</ProductName><MajorVersion>33</MajorVersion><MinorVersion>0</MinorVersion><Country>US</Country><SupportedQBXMLVersion>13.0</SupportedQBXMLVersion><IsAutomaticLogin>false</IsAutomaticLogin><QBFileMode>SingleUser</QBFileMode></HostRet>".into();
                rs
            }
            "CompanyQueryRq" => {
                let mut rs = Rs::ok(&rs_name, request_id);
                to_xml("CompanyRet", &self.fixtures.company_now(), &mut rs.body);
                rs
            }
            "PreferencesQueryRq" => {
                let mut rs = Rs::ok(&rs_name, request_id);
                to_xml(
                    "PreferencesRet",
                    &self.fixtures.preferences_now(),
                    &mut rs.body,
                );
                rs
            }
            "GeneralDetailReportQueryRq"
                if param("GeneralDetailReportType").as_deref() == Some("Journal")
                    && rq.child("ReportTxnTypeFilter").is_some() =>
            {
                self.journal_report(rq, &rs_name, request_id)
            }
            "GeneralSummaryReportQueryRq" | "GeneralDetailReportQueryRq" | "AgingReportQueryRq" => {
                let kind = param("GeneralSummaryReportType")
                    .or_else(|| param("GeneralDetailReportType"))
                    .or_else(|| param("AgingReportType"))
                    .unwrap_or_default();
                match self.fixtures.report_now(&kebab(&kind)) {
                    Some(report) => {
                        let mut rs = Rs::ok(&rs_name, request_id);
                        to_xml(
                            "ReportRet",
                            &report::from_bridge_report(&report),
                            &mut rs.body,
                        );
                        rs
                    }
                    None => Rs::error(
                        &rs_name,
                        request_id,
                        0x8004_0400,
                        format!("the fake QuickBooks has no {kind} report"),
                    ),
                }
            }
            "TransactionQueryRq" => self.census_query(rq, &rs_name, request_id),
            name => match QbdEntity::ALL
                .into_iter()
                .find(|e| request::query_name(*e) == name)
            {
                Some(entity) => self.entity_query(entity, rq, &rs_name, request_id),
                None => Rs::error(
                    &rs_name,
                    request_id,
                    0x8004_0400,
                    format!(
                        "QuickBooks found an error when parsing the provided XML text stream: {name} isn't a request"
                    ),
                ),
            },
        }
    }

    fn entity_query(
        &self,
        entity: QbdEntity,
        rq: &Node,
        rs_name: &str,
        request_id: Option<String>,
    ) -> Rs {
        let param = |name: &str| rq.child(name).map(|n| n.text.clone());
        let with_detail = param("IncludeLineItems").as_deref() == Some("true");
        // Records come straight from the fixtures (type markers included, which
        // name the element and which `to_xml` leaves out); without
        // IncludeLineItems QuickBooks omits the lines, as the bridge's lists do.
        let render = |rows: &[Value]| {
            let mut body = String::new();
            for r in rows {
                let element = ret_element(entity, r);
                let mut r = r.clone();
                if !with_detail
                    && entity.needs_detail()
                    && let Value::Object(m) = &mut r
                {
                    m.retain(|k, _| !is_detail_key(k));
                }
                to_xml(element, &r, &mut body);
            }
            body
        };
        // One record by id.
        if let Some(id) = param(entity.id_field()) {
            return match self.fixtures.get_raw(entity, &id) {
                Some(r) => {
                    let mut rs = Rs::ok(rs_name, request_id);
                    rs.body = render(&[r]);
                    rs
                }
                None => Rs::error(
                    rs_name,
                    request_id,
                    QbdError::QBXML_NOT_FOUND,
                    format!("Object \"{id}\" specified in the request cannot be found."),
                ),
            };
        }
        let (rows, iterator) = match self.page(rq, rs_name, request_id.as_deref(), || {
            self.fixtures.select(entity, &Self::list_query(entity, rq))
        }) {
            Ok(page) => page,
            Err(rs) => return *rs,
        };
        let mut rs = Self::found(rs_name, request_id, &rows, iterator);
        rs.body = render(&rows);
        rs
    }

    /// The Journal report of paychecks and liability checks. See the module docs.
    fn journal_report(&self, rq: &Node, rs_name: &str, request_id: Option<String>) -> Rs {
        let parse_error = |what: String| {
            Rs::error(
                rs_name,
                request_id.clone(),
                0x8004_0400,
                format!(
                    "QuickBooks found an error when parsing the provided XML text stream: {what}"
                ),
            )
        };
        // The schema's sequence for this request (a choice between a period and
        // a date macro, and between the modified-date filter and its macro).
        const ORDER: [&str; 18] = [
            "GeneralDetailReportType",
            "DisplayReport",
            "ReportPeriod",
            "ReportDateMacro",
            "ReportAccountFilter",
            "ReportEntityFilter",
            "ReportItemFilter",
            "ReportClassFilter",
            "ReportTxnTypeFilter",
            "ReportModifiedDateRangeFilter",
            "ReportModifiedDateRangeMacro",
            "ReportDetailLevelFilter",
            "ReportPostingStatusFilter",
            "SummarizeRowsBy",
            "IncludeColumn",
            "IncludeAccounts",
            "ReportOpenBalanceAsOf",
            "ReportBasis",
        ];
        let mut at = 0;
        for c in &rq.children {
            match ORDER.iter().position(|n| *n == c.name) {
                Some(i) if i >= at => at = i,
                Some(_) => return parse_error(format!("{} is out of order", c.name)),
                None => return parse_error(format!("{} isn't allowed here", c.name)),
            }
        }
        if rq.child("ReportPeriod").is_some() && rq.child("ReportDateMacro").is_some() {
            return parse_error("ReportPeriod and ReportDateMacro are a choice".into());
        }
        let mut entities = Vec::new();
        for f in rq
            .child("ReportTxnTypeFilter")
            .map(|f| f.children.as_slice())
            .unwrap_or_default()
        {
            match QbdEntity::for_qbxml_txn_type(&f.text) {
                Some(e) if f.name == "TxnTypeFilter" => entities.push(e),
                _ => {
                    return parse_error(format!(
                        "{} {:?} isn't a transaction type",
                        f.name, f.text
                    ));
                }
            }
        }
        let mut columns: Vec<&'static str> = Vec::new();
        for c in rq.children.iter().filter(|c| c.name == "IncludeColumn") {
            match request::JOURNAL_COLUMNS.iter().find(|k| **k == c.text) {
                Some(k) => columns.push(k),
                None => {
                    return parse_error(format!(
                        "IncludeColumn {:?} isn't one the fake knows",
                        c.text
                    ));
                }
            }
        }
        let period = |inner: &str| {
            rq.child("ReportPeriod")
                .and_then(|p| p.child(inner))
                .and_then(|n| n.text.parse::<jiff::civil::Date>().ok())
        };
        let (from, to) = (period("FromReportDate"), period("ToReportDate"));
        if rq.child("ReportPeriod").is_none()
            && rq.child("ReportDateMacro").map(|m| m.text.as_str()) != Some("All")
        {
            return parse_error("the fake only knows a period or All".into());
        }

        let title = |c: &'static str| match c {
            "TxnID" => "",
            "TxnType" => "Type",
            "RefNumber" => "Num",
            "PayrollItem" => "Payroll Item",
            "Quantity" => "Qty",
            other => other,
        };
        let data_type = |c: &'static str| match c {
            "Debit" | "Credit" => "AMTTYPE",
            "Date" => "DATETYPE",
            "Quantity" => "QUANTYPE",
            "TxnID" => "IDTYPE",
            _ => "STRTYPE",
        };
        let cols: Vec<Value> = columns
            .iter()
            .enumerate()
            .map(|(i, c)| json!({"id": i + 1, "type": data_type(c), "title": title(c), "col_type": c}))
            .collect();
        let mut rows = Vec::new();
        for entity in entities.into_iter().filter(|e| e.from_journal_report()) {
            for txn in self.fixtures.records(entity) {
                let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
                let date: Option<jiff::civil::Date> =
                    text(&txn, "TxnDate").and_then(|d| d.parse().ok());
                if from.zip(date).is_some_and(|(f, d)| d < f)
                    || to.zip(date).is_some_and(|(t, d)| d > t)
                {
                    continue;
                }
                let (mut debits, mut credits) = (Money::ZERO, Money::ZERO);
                let lines = txn
                    .get(crate::qbxml::journal::ROW_KEY)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for (n, line) in lines.iter().enumerate() {
                    let first = n == 0;
                    let mut values = serde_json::Map::new();
                    for (i, c) in columns.iter().enumerate() {
                        let v = match *c {
                            "TxnID" if first => text(&txn, "TxnID"),
                            "TxnType" if first => Some(
                                if entity == QbdEntity::Paycheck {
                                    "Paycheck"
                                } else {
                                    "Liability Check"
                                }
                                .to_owned(),
                            ),
                            "Date" if first => text(&txn, "TxnDate"),
                            "RefNumber" if first => text(&txn, "RefNumber"),
                            "Name" | "Memo" => text(line, c).or_else(|| text(&txn, c)),
                            "Account" | "PayrollItem" | "Quantity" | "Class" | "Debit"
                            | "Credit" => text(line, c),
                            _ => None,
                        };
                        if let Some(v) = v {
                            values.insert((i + 1).to_string(), Value::String(v));
                        }
                    }
                    let amount = |k: &str| {
                        text(line, k)
                            .and_then(|s| s.parse::<Money>().ok())
                            .unwrap_or(Money::ZERO)
                    };
                    debits += amount("Debit");
                    credits += amount("Credit");
                    rows.push(json!({"type": "DataRow", "label": "", "values": values}));
                }
                let mut totals = serde_json::Map::new();
                for (i, c) in columns.iter().enumerate() {
                    let v = match *c {
                        "Debit" => Some(debits),
                        "Credit" => Some(credits),
                        _ => None,
                    };
                    if let Some(v) = v {
                        totals.insert((i + 1).to_string(), Value::String(v.to_string()));
                    }
                }
                rows.push(json!({"type": "TotalRow", "label": "", "values": totals}));
            }
        }
        let report = json!({"title": "Journal", "subtitle": "All Transactions", "basis": "Accrual", "columns": cols, "rows": rows});
        let mut rs = Rs::ok(rs_name, request_id);
        to_xml(
            "ReportRet",
            &report::from_bridge_report(&report),
            &mut rs.body,
        );
        rs
    }

    fn census_query(&self, rq: &Node, rs_name: &str, request_id: Option<String>) -> Rs {
        let select = || {
            self.fixtures
                .census_rows()
                .into_iter()
                .map(|(t, id)| serde_json::json!({"TxnType": t, "TxnID": id}))
                .collect()
        };
        let (rows, iterator) = match self.page(rq, rs_name, request_id.as_deref(), select) {
            Ok(page) => page,
            Err(rs) => return *rs,
        };
        let mut rs = Self::found(rs_name, request_id, &rows, iterator);
        for r in &rows {
            to_xml("TransactionRet", r, &mut rs.body);
        }
        rs
    }

    /// The rows of this request's page, and its iterator if it has one.
    #[allow(clippy::type_complexity)]
    fn page(
        &self,
        rq: &Node,
        rs_name: &str,
        request_id: Option<&str>,
        select: impl FnOnce() -> Vec<Value>,
    ) -> Result<(Vec<Value>, Option<(usize, String)>), Box<Rs>> {
        let attr = |k: &str| {
            rq.attrs
                .iter()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v.clone())
        };
        let max: Option<usize> = rq.child("MaxReturned").and_then(|n| n.text.parse().ok());
        Ok(match attr("iterator").as_deref() {
            Some("Continue") => {
                let id = attr("iteratorID").unwrap_or_default();
                let mut open = lock(&self.iterators);
                let Some(it) = open.get_mut(&id) else {
                    return Err(Box::new(Rs::error(
                        rs_name,
                        request_id.map(str::to_owned),
                        0x8004_0400,
                        format!("iterator {id} isn't open"),
                    )));
                };
                let take = max.unwrap_or(it.rest.len()).min(it.rest.len());
                let page: Vec<Value> = it.rest.drain(..take).collect();
                let remaining = it.rest.len();
                if remaining == 0 {
                    open.remove(&id);
                }
                (page, Some((remaining, id)))
            }
            start => {
                let mut rows = select();
                if start == Some("Start") {
                    let id = {
                        let mut n = lock(&self.next_iterator);
                        *n += 1;
                        format!("{{fake-iterator-{n}}}")
                    };
                    let take = max.unwrap_or(rows.len()).min(rows.len());
                    let rest = rows.split_off(take);
                    let remaining = rest.len();
                    if remaining > 0 {
                        lock(&self.iterators).insert(id.clone(), OpenIterator { rest });
                    }
                    (rows, Some((remaining, id)))
                } else {
                    if let Some(m) = max {
                        rows.truncate(m);
                    }
                    (rows, None)
                }
            }
        })
    }

    /// An `…Rs` for these rows: status 1 when there are none, as QuickBooks says.
    fn found(
        rs_name: &str,
        request_id: Option<String>,
        rows: &[Value],
        iterator: Option<(usize, String)>,
    ) -> Rs {
        let mut rs = if rows.is_empty() && iterator.as_ref().is_none_or(|(r, _)| *r == 0) {
            Rs {
                name: rs_name.to_owned(),
                request_id,
                status: (
                    1,
                    "Info",
                    "A query request did not find a matching object in QuickBooks".into(),
                ),
                iterator: None,
                body: String::new(),
            }
        } else {
            Rs::ok(rs_name, request_id)
        };
        rs.iterator = iterator;
        rs
    }

    fn list_query(entity: QbdEntity, rq: &Node) -> ListQuery {
        let param = |name: &str| rq.child(name).map(|n| n.text.clone());
        let nested = |outer: &str, inner: &str| {
            rq.child(outer)
                .and_then(|o| o.child(inner))
                .map(|n| n.text.clone())
        };
        let mut q = ListQuery::default();
        if entity.is_transaction() {
            q.modified_after = nested("ModifiedDateRangeFilter", "FromModifiedDate");
            q.from_date = nested("TxnDateRangeFilter", "FromTxnDate").and_then(|s| s.parse().ok());
            q.to_date = nested("TxnDateRangeFilter", "ToTxnDate").and_then(|s| s.parse().ok());
            q.entity_name = nested("EntityFilter", "FullName");
        } else {
            q.modified_after = param("FromModifiedDate");
            q.active = match param("ActiveStatus").as_deref() {
                Some("ActiveOnly") | None => Active::ActiveOnly,
                Some("InactiveOnly") => Active::InactiveOnly,
                _ => Active::All,
            };
            q.name = nested("NameFilter", "Name");
        }
        q
    }
}

impl QbxmlTransport for FakeQuickBooks {
    fn exchange(&self, request: Request) -> impl Future<Output = Result<String, QbdError>> + Send {
        std::future::ready(Ok(self.answer(&request.xml)))
    }
}

/// Convert a fixture record to the qbXML QuickBooks would send for it (for
/// building test documents by hand).
pub fn record_xml(entity: QbdEntity, record: &Value) -> String {
    let mut out = String::new();
    to_xml(ret_element(entity, record), record, &mut out);
    out
}

/// The `…Rs` elements of a fake answer, for assertions.
pub fn responses(xml_doc: &str) -> Vec<xml::QueryResponse> {
    xml::parse_response(xml_doc).expect("the fake writes well-formed qbXML")
}
