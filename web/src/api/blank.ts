// Empty records with every field present, for new forms and quick-create. The
// server fills ids when they're omitted, but the API also accepts a client id,
// which lets a form keep a stable key for its lines before the first save.

import type {
  Account,
  AccountType,
  Address,
  Class,
  CompanyInfo,
  Entity,
  EntityKind,
  Item,
  ItemType,
  PaymentMethod,
  SalesTaxCode,
  Terms,
  Txn,
  TxnLine,
  TxnType,
  ImportSettings,
  QbdTransport,
} from './types';

export function newId(): string {
  return crypto.randomUUID();
}

export function blankAddress(): Address {
  return { lines: [], city: null, state: null, postal_code: null, country: null, note: null };
}

export function blankAccount(name: string, account_type: AccountType, parent?: Account | null): Account {
  return {
    id: newId(),
    name,
    full_name: parent ? `${parent.full_name}:${name}` : name,
    parent_id: parent?.id ?? null,
    sublevel: parent ? parent.sublevel + 1 : 0,
    account_type,
    number: null,
    description: null,
    bank_account_number: null,
    tax_line: null,
    role: null,
    is_active: true,
    currency: null,
    cash_flow_class: null,
    edit_seq: 0,
  };
}

export function blankEntity(name: string, kind: EntityKind, parent?: Entity | null): Entity {
  return {
    id: newId(),
    kind,
    name,
    full_name: parent ? `${parent.full_name}:${name}` : name,
    parent_id: parent?.id ?? null,
    sublevel: parent ? parent.sublevel + 1 : 0,
    is_active: true,
    company_name: null,
    salutation: null,
    first_name: null,
    middle_name: null,
    last_name: null,
    job_title: null,
    print_as: null,
    bill_address: blankAddress(),
    ship_address: blankAddress(),
    phone: null,
    alt_phone: null,
    mobile: null,
    fax: null,
    email: null,
    cc_email: null,
    website: null,
    contact: null,
    alt_contact: null,
    notes: null,
    account_number: null,
    terms_id: null,
    credit_limit: null,
    type_id: null,
    sales_rep_id: null,
    sales_tax_code_id: null,
    tax_id: null,
    is_1099: false,
    default_expense_account_id: null,
    price_level_percent: null,
    job_status: null,
    job_start_date: null,
    job_projected_end: null,
    job_end_date: null,
    job_description: null,
    job_type_id: null,
    hired_date: null,
    released_date: null,
    custom_fields: {},
    edit_seq: 0,
  };
}

export function blankItem(name: string, item_type: ItemType, parent?: Item | null): Item {
  return {
    id: newId(),
    item_type,
    name,
    full_name: parent ? `${parent.full_name}:${name}` : name,
    parent_id: parent?.id ?? null,
    sublevel: parent ? parent.sublevel + 1 : 0,
    is_active: true,
    sku: null,
    unit_of_measure: null,
    sales_description: null,
    sales_price: null,
    is_percent: false,
    income_account_id: null,
    has_purchase_info: false,
    purchase_description: null,
    purchase_cost: null,
    expense_account_id: null,
    preferred_vendor_id: null,
    asset_account_id: null,
    reorder_point: null,
    quantity_on_hand: '0',
    average_cost: '0',
    tax_rate: null,
    tax_agency_id: null,
    sales_tax_code_id: null,
    components: [],
    print_components: false,
    deposit_account_id: null,
    edit_seq: 0,
  };
}

export function blankClass(name: string, parent?: Class | null): Class {
  return {
    id: newId(),
    name,
    full_name: parent ? `${parent.full_name}:${name}` : name,
    parent_id: parent?.id ?? null,
    sublevel: parent ? parent.sublevel + 1 : 0,
    is_active: true,
    edit_seq: 0,
  };
}

/** Net 30, the terms QBD offers first. */
export function blankTerms(name: string): Terms {
  return { id: newId(), name, is_active: true, kind: { type: 'Standard', due_days: 30, discount_days: null, discount_percent: null }, edit_seq: 0 };
}

export function blankPaymentMethod(name: string): PaymentMethod {
  return { id: newId(), name, kind: 'Other', is_active: true, edit_seq: 0 };
}

export function blankSalesTaxCode(name: string): SalesTaxCode {
  return { id: newId(), name, description: null, is_taxable: true, is_active: true, edit_seq: 0 };
}

/**
 * A new company's information with QBD's defaults for a company that has not
 * turned anything on yet: no account numbers or classes, sales tax and
 * inventory off, estimates on, payments to Undeposited Funds, journal entries
 * numbered, a January fiscal year.
 */
export function blankCompanyInfo(name: string): CompanyInfo {
  return {
    name,
    legal_name: null,
    address: blankAddress(),
    legal_address: blankAddress(),
    phone: null,
    email: null,
    website: null,
    ein: null,
    fiscal_year_start_month: 1,
    tax_year_start_month: 1,
    tax_form: null,
    home_currency: 'USD',
    preferences: {
      use_account_numbers: false,
      use_class_tracking: false,
      prompt_for_class: false,
      warn_days_past: 90,
      warn_days_future: 30,
      auto_number_journal_entries: true,
      inventory_enabled: false,
      estimates_enabled: true,
      sales_orders_enabled: false,
      progress_invoicing: false,
      sales_tax_enabled: false,
      sales_tax_on_cash_basis: false,
      reports_cash_basis: false,
      billable_by_default: true,
      default_markup_percent: null,
      use_undeposited_funds: true,
      auto_apply_payments: true,
      default_check_account: null,
      default_deposit_account: null,
      multi_currency: false,
    },
    theme_color: null,
  };
}

export function blankLine(kind: TxnLine['kind']): TxnLine {
  return {
    id: newId(),
    kind,
    account_id: null,
    item_id: null,
    description: null,
    quantity: null,
    unit_of_measure: null,
    rate: null,
    rate_is_percent: false,
    amount: 0,
    class_id: null,
    entity_id: null,
    billable: 'NotBillable',
    sales_tax_code_id: null,
    payment_method_id: null,
    check_number: null,
    linked_txn_id: null,
    linked_line_id: null,
    is_closed: false,
    service_date: null,
    other1: null,
    other2: null,
    quantity_change: null,
    extra: null,
  };
}

export function blankTxn(txn_type: TxnType, date: string): Txn {
  return {
    id: newId(),
    txn_type,
    date,
    number: null,
    entity_id: null,
    account_id: null,
    to_account_id: null,
    ar_ap_account_id: null,
    amount: 0,
    memo: null,
    class_id: null,
    terms_id: null,
    due_date: null,
    ship_date: null,
    discount_date: null,
    po_number: null,
    sales_rep_id: null,
    payment_method_id: null,
    sales_tax_item_id: null,
    customer_tax_code_id: null,
    bill_address: blankAddress(),
    ship_address: blankAddress(),
    message: null,
    is_to_be_printed: false,
    is_to_be_emailed: false,
    is_pending: false,
    is_void: false,
    is_adjustment: false,
    is_manually_closed: false,
    currency: null,
    exchange_rate: null,
    lines: [],
    applications: [],
    edit_seq: 0,
    created_at: null,
    modified_at: null,
    created_by: null,
    modified_by: null,
    extra: null,
  };
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * QuickBooks import settings with nothing filled in (New company → From
 * QuickBooks); the server mints the Web Connector's user name and `.qwc` ids.
 */
export function blankConnection(transport: QbdTransport): ImportSettings {
  return {
    transport,
    bridge: { url: '', key_ref: null, delay_ms: 100 },
    qbwc: { user_name: '', app_url: null, run_every_minutes: null, owner_id: NIL_UUID, file_id: NIL_UUID },
    sdk: { file_mode: 'dont_care', quickbooks: null },
    company_file: '',
  };
}
