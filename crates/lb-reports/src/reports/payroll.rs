//! The Employees & Payroll reports, read from `payroll_line` (one row per
//! payroll line of a non-void paycheck or liability check, amounts positive in
//! the payroll item's own sense; `lb_store::payroll`).
//!
//! - **Payroll Summary**: a column per employee paid in the range (hours and
//!   amount when any wage line has hours) and a TOTAL; rows are QBD's: gross pay
//!   by wage and addition item, taxes and deductions withheld (negative), net
//!   pay, then the employer's taxes and contributions.
//! - **Payroll Detail**: every payroll line of paychecks and liability checks in
//!   the range, grouped by employee (liability checks under their payee), each
//!   line drilling to its transaction.
//! - **Payroll Liability Balances**: each liability item, grouped by kind, with
//!   a column per month (accrued by paychecks dated in it, less paid by liability
//!   checks whose period ends in it, else dated in it) and the balance for the
//!   range: the same numbers as `lb_store::payroll::liabilities`, which Pay
//!   Payroll Liabilities uses.
//! - **Employee Earnings Summary**: a row per employee, a column per payroll
//!   item (earnings, then Gross Pay, withholdings as negatives, Net Pay, then the
//!   employer's items).
//!
//! Payroll reports have no basis (a paycheck is paid when it is written) and
//! take calendar-year dates by default, whatever the fiscal year.

use std::collections::{HashMap, HashSet};

use jiff::civil::Date;
use lb_core::{
    DateRange, EntityId, EntityKind, Money, PaidBy, PayrollEffect, PayrollItem, PayrollItemId,
    PayrollItemKind, TxnType,
};
use lb_store::payroll::{self as store, PayrollLine};
use rust_decimal::Decimal;

use crate::model::{Cell, Column, ColumnKind, Drill, Report, Row, RowKind};
use crate::request::{ColumnLayout, ReportId};
use crate::{Result, Run, dates};

/// Where an item sits on the Payroll Summary and the Employee Earnings
/// Summary, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
enum Section {
    Wage,
    Addition,
    TaxWithheld,
    Deduction,
    EmployerTax,
    Contribution,
}

impl Section {
    fn of(item: &PayrollItem) -> Section {
        match item.kind {
            PayrollItemKind::Wage => Section::Wage,
            PayrollItemKind::Addition => Section::Addition,
            PayrollItemKind::Deduction => Section::Deduction,
            PayrollItemKind::CompanyContribution => Section::Contribution,
            PayrollItemKind::FederalTax | PayrollItemKind::StateTax | PayrollItemKind::OtherTax => {
                match item.paid_by {
                    PaidBy::Employee => Section::TaxWithheld,
                    PaidBy::Company => Section::EmployerTax,
                }
            }
        }
    }
}

/// Taxes in QBD's order: federal, state, other.
fn tax_rank(kind: PayrollItemKind) -> u8 {
    match kind {
        PayrollItemKind::FederalTax => 0,
        PayrollItemKind::StateTax => 1,
        _ => 2,
    }
}

/// The Payroll Item List, in report order (section, tax level, name).
struct Items {
    list: Vec<PayrollItem>,
    ix: HashMap<PayrollItemId, usize>,
}

impl Items {
    fn load(r: &Run<'_>) -> Result<Items> {
        // The store lists by name; keep that within each section.
        let mut list: Vec<PayrollItem> = lb_store::lists::list(r.c, true)?;
        list.sort_by_key(|i| (Section::of(i), tax_rank(i.kind)));
        let ix = list.iter().enumerate().map(|(n, i)| (i.id, n)).collect();
        Ok(Items { list, ix })
    }

    fn get(&self, id: PayrollItemId) -> Option<&PayrollItem> {
        self.ix.get(&id).map(|&n| &self.list[n])
    }

    /// Items of a section with something in `used` (or every active one, with
    /// zero rows shown).
    fn in_section<'a>(
        &'a self,
        section: Section,
        used: &'a HashSet<PayrollItemId>,
        show_zero: bool,
    ) -> impl Iterator<Item = &'a PayrollItem> + 'a {
        self.list.iter().filter(move |i| {
            Section::of(i) == section && (used.contains(&i.id) || (show_zero && i.is_active))
        })
    }
}

/// An amount as the summaries show it: withholdings negative.
fn shown(item: &PayrollItem, amount: Money) -> Money {
    if item.effect() == PayrollEffect::Withholding {
        -amount
    } else {
        amount
    }
}

fn decimal_text(d: Decimal) -> String {
    d.normalize().to_string()
}

fn passes_names(r: &Run<'_>, entity: Option<EntityId>) -> bool {
    r.filter
        .names
        .as_ref()
        .is_none_or(|names| entity.is_some_and(|e| names.contains(&e)))
}

/// Paycheck lines dated in the range, for the employees the filter allows.
fn paycheck_lines(r: &Run<'_>) -> Result<Vec<PayrollLine>> {
    let mut lines = store::lines(r.c, r.range.from, r.range.to, &[TxnType::Paycheck])?;
    lines.retain(|l| passes_names(r, l.entity_id));
    Ok(lines)
}

/// Names in report order: by name, people without one last.
fn sort_names(r: &Run<'_>, names: &mut [Option<EntityId>]) {
    names.sort_by_key(|e| {
        (
            e.is_none(),
            e.and_then(|e| r.ctx.entity_kind(e))
                .is_some_and(|k| k != EntityKind::Employee),
            r.ctx.entity_name(*e).unwrap_or_default().to_lowercase(),
        )
    });
}

/// QuickZoom from an employee's figure to their payroll detail.
fn employee_drill(r: &Run<'_>, employee: Option<EntityId>) -> Option<Drill> {
    r.drill_to(ReportId::PayrollDetail, r.range, |f| {
        f.names = employee.into_iter().collect();
        f.txn_types = vec![TxnType::Paycheck];
    })
}

// ---------------------------------------------------------------------------
// Payroll Summary

#[derive(Clone, Copy, Default)]
struct Figure {
    amount: Money,
    hours: Option<Decimal>,
}

impl Figure {
    fn add(&mut self, other: Figure) {
        self.amount += other.amount;
        if let Some(h) = other.hours {
            *self.hours.get_or_insert(Decimal::ZERO) += h;
        }
    }
}

pub(crate) fn payroll_summary(r: &Run<'_>) -> Result<Report> {
    let items = Items::load(r)?;
    let lines = paycheck_lines(r)?;
    let mut employees: Vec<Option<EntityId>> = lines
        .iter()
        .map(|l| l.entity_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    sort_names(r, &mut employees);
    let col_of: HashMap<Option<EntityId>, usize> =
        employees.iter().enumerate().map(|(i, e)| (*e, i)).collect();
    // (item, employee column) → amount as shown, hours.
    let mut by: HashMap<(PayrollItemId, usize), Figure> = HashMap::new();
    let mut used = HashSet::new();
    let mut any_hours = false;
    for l in &lines {
        let Some(item) = items.get(l.payroll_item_id) else {
            continue;
        };
        let hours = (item.kind == PayrollItemKind::Wage)
            .then_some(l.quantity)
            .flatten();
        any_hours |= hours.is_some();
        used.insert(item.id);
        by.entry((item.id, col_of[&l.entity_id]))
            .or_default()
            .add(Figure {
                amount: shown(item, l.amount),
                hours,
            });
    }

    let n = employees.len();
    let mut columns = vec![Column::new("label", "", ColumnKind::Text)];
    let mut add_cols = |id: &str, name: String| {
        let group = any_hours.then(|| name.clone());
        if any_hours {
            columns.push(
                Column::new(format!("h{id}"), "Hours", ColumnKind::Number).grouped(group.clone()),
            );
        }
        let label = if any_hours { "Amount".to_owned() } else { name };
        columns.push(Column::new(format!("e{id}"), label, ColumnKind::Money).grouped(group));
    };
    for (i, e) in employees.iter().enumerate() {
        add_cols(
            &i.to_string(),
            r.ctx
                .entity_name(*e)
                .unwrap_or_else(|| "No name".to_owned()),
        );
    }
    add_cols("total", "TOTAL".to_owned());
    // The TOTAL columns read "hours"/"total" rather than "htotal"/"etotal".
    let last = columns.len() - 1;
    columns[last].id = "total".to_owned();
    if any_hours {
        columns[last - 1].id = "hours".to_owned();
    }
    let width = columns.len();

    // One row's cells from its per-employee figures (`drill`: the employee
    // amounts drill to their detail).
    let cells = |label: String, figs: &[Figure], drill: bool| -> Vec<Cell> {
        let mut out = Vec::with_capacity(width);
        out.push(Cell::text(label));
        let mut total = Figure::default();
        let mut push = |f: Figure, d: Option<Drill>| {
            if any_hours {
                out.push(
                    f.hours
                        .map_or(Cell::EMPTY, |h| Cell::number(decimal_text(h))),
                );
            }
            out.push(Cell::money(f.amount).drill(d));
        };
        for (i, f) in figs.iter().enumerate() {
            total.add(*f);
            push(*f, drill.then(|| employee_drill(r, employees[i])).flatten());
        }
        push(total, None);
        out
    };
    let header = |label: &str, depth: u32| {
        let mut c = vec![Cell::EMPTY; width];
        c[0] = Cell::text(label);
        Row::new(RowKind::Header, depth, c)
    };
    let show_zero = r.req.show_zero_rows;
    let mut rows = Vec::new();
    // The item rows of some sections, returning their per-employee sum.
    let section_rows = |rows: &mut Vec<Row>, sections: &[Section], depth: u32| {
        let mut sum = vec![Figure::default(); n];
        for &s in sections {
            for item in items.in_section(s, &used, show_zero) {
                let figs: Vec<Figure> = (0..n)
                    .map(|i| by.get(&(item.id, i)).copied().unwrap_or_default())
                    .collect();
                for (acc, f) in sum.iter_mut().zip(&figs) {
                    acc.add(*f);
                }
                rows.push(Row::new(
                    RowKind::Data,
                    depth,
                    cells(item.name.clone(), &figs, true),
                ));
            }
        }
        sum
    };

    rows.push(header("Employee Wages, Taxes and Adjustments", 0));
    rows.push(header("Gross Pay", 1));
    let gross = section_rows(&mut rows, &[Section::Wage, Section::Addition], 2);
    rows.push(Row::new(
        RowKind::Subtotal,
        1,
        cells("Total Gross Pay".into(), &gross, false),
    ));
    rows.push(header("Taxes Withheld", 1));
    let taxes = section_rows(&mut rows, &[Section::TaxWithheld], 2);
    rows.push(Row::new(
        RowKind::Subtotal,
        1,
        cells("Total Taxes Withheld".into(), &taxes, false),
    ));
    rows.push(header("Deductions from Net Pay", 1));
    let deductions = section_rows(&mut rows, &[Section::Deduction], 2);
    rows.push(Row::new(
        RowKind::Subtotal,
        1,
        cells("Total Deductions from Net Pay".into(), &deductions, false),
    ));
    let net: Vec<Figure> = (0..n)
        .map(|i| Figure {
            amount: gross[i].amount + taxes[i].amount + deductions[i].amount,
            hours: None,
        })
        .collect();
    rows.push(Row::new(
        RowKind::Subtotal,
        1,
        cells("Net Pay".into(), &net, true),
    ));
    rows.push(Row::spacer(width));
    rows.push(header("Employer Taxes and Contributions", 0));
    let employer = section_rows(&mut rows, &[Section::EmployerTax, Section::Contribution], 1);
    rows.push(Row::new(
        RowKind::Subtotal,
        0,
        cells(
            "Total Employer Taxes and Contributions".into(),
            &employer,
            false,
        ),
    ));
    Ok(r.finish(r.range_line(), columns, rows, Vec::new()))
}

// ---------------------------------------------------------------------------
// Payroll Detail

pub(crate) fn payroll_detail(r: &Run<'_>) -> Result<Report> {
    let items = Items::load(r)?;
    let types: Vec<TxnType> = [TxnType::Paycheck, TxnType::LiabilityCheck]
        .into_iter()
        .filter(|t| r.filter.txn_types.as_ref().is_none_or(|s| s.contains(t)))
        .collect();
    let mut lines = if types.is_empty() {
        Vec::new()
    } else {
        store::lines(r.c, r.range.from, r.range.to, &types)?
    };
    lines.retain(|l| passes_names(r, l.entity_id));
    let columns = vec![
        Column::new("label", "", ColumnKind::Text),
        Column::new("date", "Date", ColumnKind::Date),
        Column::new("num", "Num", ColumnKind::Text),
        Column::new("type", "Type", ColumnKind::Text),
        Column::new("period", "Pay Period", ColumnKind::Text),
        Column::new("item", "Payroll Item", ColumnKind::Text),
        Column::new("qty", "Qty", ColumnKind::Number),
        Column::new("rate", "Rate", ColumnKind::Number),
        Column::new("amount", "Amount", ColumnKind::Money),
    ];
    let width = columns.len();
    let mut names: Vec<Option<EntityId>> = lines
        .iter()
        .map(|l| l.entity_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    sort_names(r, &mut names);
    let mut rows = Vec::new();
    for name in names {
        let label = r
            .ctx
            .entity_name(name)
            .unwrap_or_else(|| "No name".to_owned());
        let mut head = vec![Cell::EMPTY; width];
        head[0] = Cell::text(label.clone());
        rows.push(
            Row::new(RowKind::Header, 0, head)
                .drill(name.map(|entity_id| Drill::Name { entity_id })),
        );
        let mut sum = Money::ZERO;
        for l in lines.iter().filter(|l| l.entity_id == name) {
            let item = items.get(l.payroll_item_id);
            // A paycheck's lines as they affect it (withholdings negative); a
            // liability check's as paid.
            let amount = match (l.txn_type, item) {
                (TxnType::Paycheck, Some(i)) => shown(i, l.amount),
                _ => l.amount,
            };
            sum += amount;
            let period = if l.period_start.is_some() || l.period_end.is_some() {
                Cell::text(dates::short_range(DateRange {
                    from: l.period_start,
                    to: l.period_end,
                }))
            } else {
                Cell::EMPTY
            };
            rows.push(
                Row::new(
                    RowKind::Data,
                    1,
                    vec![
                        Cell::EMPTY,
                        Cell::date(l.date),
                        Cell::opt_text(l.number.clone()),
                        Cell::text(l.txn_type.label()),
                        period,
                        Cell::text(item.map_or("(unknown payroll item)", |i| i.name.as_str())),
                        l.quantity
                            .map_or(Cell::EMPTY, |q| Cell::number(decimal_text(q))),
                        l.rate
                            .map_or(Cell::EMPTY, |q| Cell::number(decimal_text(q))),
                        Cell::money(amount),
                    ],
                )
                .drill(Run::txn_drill(l.txn_id)),
            );
        }
        let mut total = vec![Cell::EMPTY; width];
        total[0] = Cell::text(format!("Total {label}"));
        total[width - 1] = Cell::money(sum);
        rows.push(Row::new(RowKind::Subtotal, 0, total));
    }
    let notes = vec![
        "Paycheck amounts are as they affect the paycheck: withholdings negative, the employer's items positive.".to_owned(),
    ];
    Ok(r.finish(r.range_line(), columns, rows, notes))
}

// ---------------------------------------------------------------------------
// Payroll Liability Balances

/// The liability groups, in order.
const LIABILITY_GROUPS: [(&str, &[PayrollItemKind]); 5] = [
    ("Federal Taxes", &[PayrollItemKind::FederalTax]),
    ("State Taxes", &[PayrollItemKind::StateTax]),
    ("Other Taxes", &[PayrollItemKind::OtherTax]),
    ("Deductions", &[PayrollItemKind::Deduction]),
    (
        "Company Contributions",
        &[PayrollItemKind::CompanyContribution],
    ),
];

/// The day a liability check counts on: the end of the period it pays for,
/// else its date (as `lb_store::payroll::liabilities` counts it).
fn counts_on(l: &PayrollLine) -> Date {
    if l.txn_type == TxnType::LiabilityCheck {
        l.period_end.unwrap_or(l.date)
    } else {
        l.date
    }
}

pub(crate) fn liability_balances(r: &Run<'_>) -> Result<Report> {
    let items = Items::load(r)?;
    let in_range =
        |d: Date| r.range.from.is_none_or(|f| d >= f) && r.range.to.is_none_or(|t| d <= t);
    // Paychecks by date; liability checks by the period they pay, whenever
    // they were written.
    let mut lines = store::lines(r.c, r.range.from, r.range.to, &[TxnType::Paycheck])?;
    lines.extend(
        store::lines(r.c, None, None, &[TxnType::LiabilityCheck])?
            .into_iter()
            .filter(|l| in_range(counts_on(l))),
    );
    lines.retain(|l| {
        items
            .get(l.payroll_item_id)
            .is_some_and(PayrollItem::is_liability)
    });

    // The months: the range's, or the data's where the range is open.
    let first = r.range.from.or_else(|| lines.iter().map(counts_on).min());
    let last = r
        .range
        .to
        .or_else(|| lines.iter().map(counts_on).max())
        .or(Some(r.ctx.today));
    let months = match (first, last) {
        (Some(f), Some(t)) => dates::buckets(f, t, ColumnLayout::Month, r.ctx.fiscal_start()),
        _ => Vec::new(),
    };
    let month_of = |d: Date| months.iter().position(|m| m.contains(d));

    // item → per month (accrued − paid), and whether anything moved.
    let mut by: HashMap<PayrollItemId, Vec<Money>> = HashMap::new();
    let mut moved: HashSet<PayrollItemId> = HashSet::new();
    for l in &lines {
        let Some(m) = month_of(counts_on(l)) else {
            continue;
        };
        let signed = if l.txn_type == TxnType::Paycheck {
            l.amount
        } else {
            -l.amount
        };
        by.entry(l.payroll_item_id)
            .or_insert_with(|| vec![Money::ZERO; months.len()])[m] += signed;
        if !l.amount.is_zero() {
            moved.insert(l.payroll_item_id);
        }
    }

    let mut columns = vec![Column::new("label", "", ColumnKind::Text)];
    for (i, m) in months.iter().enumerate() {
        columns.push(Column::new(
            format!("m{i}"),
            dates::short_range(*m),
            ColumnKind::Money,
        ));
    }
    columns.push(Column::new("balance", "BALANCE", ColumnKind::Money));
    let width = columns.len();
    let cells = |label: String, per_month: &[Money]| -> Vec<Cell> {
        let mut out = vec![Cell::text(label)];
        out.extend(per_month.iter().map(|m| Cell::money(*m)));
        out.push(Cell::money(per_month.iter().copied().sum()));
        out
    };
    let show_zero = r.req.show_zero_rows;
    let detail = r.drill_to(ReportId::PayrollDetail, r.range, |_| {});
    let mut rows = Vec::new();
    let mut grand = vec![Money::ZERO; months.len()];
    for (heading, kinds) in LIABILITY_GROUPS {
        let members: Vec<&PayrollItem> = items
            .list
            .iter()
            .filter(|i| {
                kinds.contains(&i.kind)
                    && i.is_liability()
                    && (moved.contains(&i.id) || (show_zero && i.is_active))
            })
            .collect();
        if members.is_empty() {
            continue;
        }
        let mut head = vec![Cell::EMPTY; width];
        head[0] = Cell::text(heading);
        rows.push(Row::new(RowKind::Header, 0, head));
        let mut sum = vec![Money::ZERO; months.len()];
        for item in members {
            let per = by
                .get(&item.id)
                .cloned()
                .unwrap_or_else(|| vec![Money::ZERO; months.len()]);
            for (s, m) in sum.iter_mut().zip(&per) {
                *s += *m;
            }
            rows.push(
                Row::new(RowKind::Data, 1, cells(item.name.clone(), &per)).drill(detail.clone()),
            );
        }
        for (g, s) in grand.iter_mut().zip(&sum) {
            *g += *s;
        }
        rows.push(Row::new(
            RowKind::Subtotal,
            0,
            cells(format!("Total {heading}"), &sum),
        ));
    }
    rows.push(Row::new(RowKind::Total, 0, cells("TOTAL".into(), &grand)));
    let notes = vec![
        "Paychecks count in the month they are dated; liability checks in the month their period ends (else their date).".to_owned(),
    ];
    Ok(r.finish(r.range_line(), columns, rows, notes))
}

// ---------------------------------------------------------------------------
// Employee Earnings Summary

pub(crate) fn employee_earnings(r: &Run<'_>) -> Result<Report> {
    let items = Items::load(r)?;
    let lines = paycheck_lines(r)?;
    let mut employees: Vec<Option<EntityId>> = lines
        .iter()
        .map(|l| l.entity_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    sort_names(r, &mut employees);
    let mut by: HashMap<(Option<EntityId>, PayrollItemId), Money> = HashMap::new();
    let mut used = HashSet::new();
    for l in &lines {
        let Some(item) = items.get(l.payroll_item_id) else {
            continue;
        };
        used.insert(item.id);
        *by.entry((l.entity_id, item.id)).or_default() += shown(item, l.amount);
    }
    let show_zero = r.req.show_zero_rows;

    /// What a column holds.
    enum Col<'a> {
        Item(&'a PayrollItem),
        Gross,
        Net,
    }
    let mut layout: Vec<Col<'_>> = Vec::new();
    for s in [Section::Wage, Section::Addition] {
        layout.extend(items.in_section(s, &used, show_zero).map(Col::Item));
    }
    layout.push(Col::Gross);
    for s in [Section::TaxWithheld, Section::Deduction] {
        layout.extend(items.in_section(s, &used, show_zero).map(Col::Item));
    }
    layout.push(Col::Net);
    for s in [Section::EmployerTax, Section::Contribution] {
        layout.extend(items.in_section(s, &used, show_zero).map(Col::Item));
    }

    let mut columns = vec![Column::new("label", "", ColumnKind::Text)];
    for (i, c) in layout.iter().enumerate() {
        columns.push(match c {
            Col::Item(item) => Column::new(format!("i{i}"), item.name.clone(), ColumnKind::Money),
            Col::Gross => Column::new("gross", "Gross Pay", ColumnKind::Money),
            Col::Net => Column::new("net", "Net Pay", ColumnKind::Money),
        });
    }
    // One employee's (or everyone's) figures, in column order.
    let figures = |who: &[Option<EntityId>]| -> Vec<Money> {
        let amount = |item: &PayrollItem| -> Money {
            who.iter()
                .map(|e| by.get(&(*e, item.id)).copied().unwrap_or_default())
                .sum()
        };
        let in_sections = |ss: &[Section]| -> Money {
            items
                .list
                .iter()
                .filter(|i| ss.contains(&Section::of(i)))
                .map(amount)
                .sum()
        };
        let gross = in_sections(&[Section::Wage, Section::Addition]);
        let net = gross + in_sections(&[Section::TaxWithheld, Section::Deduction]);
        layout
            .iter()
            .map(|c| match c {
                Col::Item(item) => amount(item),
                Col::Gross => gross,
                Col::Net => net,
            })
            .collect()
    };
    let mut rows = Vec::new();
    for e in &employees {
        let drill = employee_drill(r, *e);
        let mut cells = vec![Cell::text(
            r.ctx
                .entity_name(*e)
                .unwrap_or_else(|| "No name".to_owned()),
        )];
        cells.extend(
            figures(std::slice::from_ref(e))
                .into_iter()
                .map(|m| Cell::money(m).drill(drill.clone())),
        );
        rows.push(
            Row::new(RowKind::Data, 0, cells).drill(e.map(|entity_id| Drill::Name { entity_id })),
        );
    }
    let mut total = vec![Cell::text("TOTAL")];
    total.extend(figures(&employees).into_iter().map(Cell::money));
    rows.push(Row::new(RowKind::Total, 0, total));
    Ok(r.finish(r.range_line(), columns, rows, Vec::new()))
}
