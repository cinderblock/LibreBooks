// The desktop Home page's workflow: QuickBooks users find their way by its
// lanes (vendors, customers, banking, company), each a chain of the forms in
// the order the work happens, with arrows between. Drawn here from scratch:
// icon tiles on rails, not a picture.

import { Badge, Text, Tooltip, UnstyledButton } from '@mantine/core';
import {
  IconArrowsExchange,
  IconBook2,
  IconBuildingBank,
  IconBuildingStore,
  IconCash,
  IconCashBanknote,
  IconChecklist,
  IconChecks,
  IconCreditCard,
  IconFileDollar,
  IconFileInvoice,
  IconFilePencil,
  IconFileUpload,
  IconId,
  IconListDetails,
  IconListTree,
  IconListNumbers,
  IconPackageImport,
  IconPackages,
  IconReceipt,
  IconReceiptRefund,
  IconRefreshDot,
  IconScale,
  IconShoppingCart,
  IconUsers,
  IconWallet,
} from '@tabler/icons-react';
import type { CSSProperties, ReactNode } from 'react';
import { useComboHint } from '~/keyboard/KeyboardProvider';
import type { CommandId } from '~/keyboard/commands';
import type { MenuPrefs } from '~/shell/menus';
import { useOpenWindow } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import classes from './home.module.css';

interface Step {
  label: string;
  icon: ReactNode;
  path: string;
  command?: CommandId;
  /** A count to badge the tile with (bills due, payments to deposit). */
  count?: number;
  todo?: boolean;
}

function Node({ step, i }: { step: Step; i: number }) {
  const open = useOpenWindow();
  const hint = useComboHint(step.command ?? 'palette.open');
  const tile = (
    <UnstyledButton className={classes.node} onClick={() => open(step.path)} data-todo={step.todo || undefined} style={{ '--i': i } as CSSProperties}>
      <span className={classes.nodeIcon}>
        {step.icon}
        {!!step.count && (
          <Badge className={classes.nodeCount} size="xs" circle variant="filled" color="orange">
            {step.count > 99 ? '99+' : step.count}
          </Badge>
        )}
      </span>
      <span className={classes.nodeLabel}>
        {step.label}
        {step.todo && <span className={classes.soon}>Coming soon</span>}
      </span>
    </UnstyledButton>
  );
  const tip = step.todo ? 'Not built yet' : step.command && hint ? hint : null;
  return tip ? (
    <Tooltip label={tip} openDelay={500}>
      {tile}
    </Tooltip>
  ) : (
    tile
  );
}

/** One lane: its name (opening the lane's center), the main chain with arrows, and side doors below. */
function Lane({ title, icon, tone, centerPath, chain, side, start = 0, loose }: { title: string; icon: ReactNode; tone: string; centerPath?: string; chain: Step[]; side?: Step[]; start?: number; loose?: boolean }) {
  const open = useOpenWindow();
  return (
    <section className={classes.lane} style={{ '--tone': `var(--mantine-color-${tone}-6)`, '--tone-soft': `var(--mantine-color-${tone}-light)`, '--tone-text': `var(--mantine-color-${tone}-light-color)` } as CSSProperties} aria-label={title}>
      <UnstyledButton className={classes.laneHead} onClick={() => centerPath && open(centerPath)} disabled={!centerPath}>
        <span className={classes.laneIcon}>{icon}</span>
        <span className={classes.laneTitle}>{title}</span>
      </UnstyledButton>
      <div className={classes.laneBody}>
        <div className={classes.chain} data-loose={loose || undefined}>
          {chain.map((s, j) => (
            <div key={s.label} className={classes.link}>
              {j > 0 && !loose && <span className={classes.arrow} aria-hidden />}
              <Node step={s} i={start + j} />
            </div>
          ))}
        </div>
        {side && side.length > 0 && (
          <div className={classes.side}>
            {side.map((s) => (
              <SideLink key={s.label} step={s} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function SideLink({ step }: { step: Step }) {
  const open = useOpenWindow();
  return (
    <UnstyledButton className={classes.sideLink} onClick={() => open(step.path)} data-todo={step.todo || undefined}>
      {step.icon}
      <Text span size="sm">
        {step.label}
      </Text>
      {!!step.count && (
        <Badge size="xs" variant="light" color="orange">
          {step.count}
        </Badge>
      )}
    </UnstyledButton>
  );
}

export interface FlowCounts {
  billsDue: number;
  toDeposit: number;
  overdueInvoices: number;
  /** Payroll items with something still owed through today. */
  liabilitiesOwed: number;
}

export function HomeFlow({ prefs, counts, registerPath }: { prefs: MenuPrefs; counts: FlowCounts; registerPath: string }) {
  const estimates = prefs?.estimates_enabled ?? true;
  const salesOrders = prefs?.sales_orders_enabled ?? true;
  const I = 22;
  return (
    <div className={classes.flow}>
      <Lane
        title="Vendors"
        tone="orange"
        icon={<IconBuildingStore size={18} />}
        centerPath={paths.vendors()}
        chain={[
          { label: 'Purchase Orders', icon: <IconShoppingCart size={I} />, path: paths.form('purchase-order'), command: 'form.purchaseOrder' },
          { label: 'Receive Items', icon: <IconPackageImport size={I} />, path: paths.form('receive-items') },
          { label: 'Enter Bills', icon: <IconReceipt size={I} />, path: paths.form('bill'), command: 'form.bill' },
          { label: 'Pay Bills', icon: <IconWallet size={I} />, path: paths.form('pay-bills'), command: 'form.payBills', count: counts.billsDue },
        ]}
        side={[
          { label: 'Vendor credits', icon: <IconReceiptRefund size={16} />, path: paths.form('vendor-credit') },
          { label: 'Card charges', icon: <IconCreditCard size={16} />, path: paths.form('cc-charge') },
        ]}
      />
      <Lane
        title="Customers"
        tone="blue"
        icon={<IconUsers size={18} />}
        centerPath={paths.customers()}
        start={4}
        chain={[
          ...(estimates ? [{ label: 'Estimates', icon: <IconFilePencil size={I} />, path: paths.form('estimate'), command: 'form.estimate' as const }] : []),
          ...(salesOrders ? [{ label: 'Sales Orders', icon: <IconChecklist size={I} />, path: paths.form('sales-order'), command: 'form.salesOrder' as const }] : []),
          { label: 'Create Invoices', icon: <IconFileInvoice size={I} />, path: paths.form('invoice'), command: 'form.invoice', count: counts.overdueInvoices },
          { label: 'Receive Payments', icon: <IconCash size={I} />, path: paths.form('receive-payment'), command: 'form.receivePayment' },
          { label: 'Record Deposits', icon: <IconBuildingBank size={I} />, path: paths.form('deposit'), command: 'form.deposit', count: counts.toDeposit },
        ]}
        side={[
          { label: 'Sales receipts', icon: <IconFileDollar size={16} />, path: paths.form('sales-receipt') },
          { label: 'Statement charges', icon: <IconListDetails size={16} />, path: paths.statementCharges() },
          { label: 'Refunds & credits', icon: <IconReceiptRefund size={16} />, path: paths.form('credit-memo') },
        ]}
      />
      <Lane
        title="Employees"
        tone="grape"
        icon={<IconId size={18} />}
        centerPath={paths.employees()}
        start={9}
        chain={[
          { label: 'Pay Employees', icon: <IconCash size={I} />, path: paths.form('pay-employees') },
          { label: 'Pay Liabilities', icon: <IconCashBanknote size={I} />, path: paths.form('pay-liabilities'), count: counts.liabilitiesOwed },
        ]}
        side={[
          { label: 'Payroll items', icon: <IconListNumbers size={16} />, path: paths.list('payroll-items') },
          { label: 'Import pay runs', icon: <IconFileUpload size={16} />, path: paths.form('payroll-import') },
          { label: 'Employee Center', icon: <IconUsers size={16} />, path: paths.employees() },
        ]}
      />
      <Lane
        title="Banking"
        tone="brand"
        icon={<IconBuildingBank size={18} />}
        centerPath={paths.banking()}
        start={10}
        chain={[
          { label: 'Write Checks', icon: <IconChecks size={I} />, path: paths.newCheck(), command: 'form.writeChecks' },
          { label: 'Check Register', icon: <IconBook2 size={I} />, path: registerPath },
          { label: 'Reconcile', icon: <IconScale size={I} />, path: paths.form('reconcile') },
        ]}
        side={[
          { label: 'Transfer funds', icon: <IconArrowsExchange size={16} />, path: paths.form('transfer') },
          { label: 'Bank feeds', icon: <IconRefreshDot size={16} />, path: paths.feeds() },
        ]}
      />
      <Lane
        title="Company"
        tone="gray"
        icon={<IconPackages size={18} />}
        centerPath={paths.company()}
        start={13}
        loose
        chain={[
          { label: 'Chart of Accounts', icon: <IconListTree size={I} />, path: paths.accounts(), command: 'nav.chartOfAccounts' },
          { label: 'Items & Services', icon: <IconPackages size={I} />, path: paths.list('items') },
          { label: 'Journal Entry', icon: <IconScale size={I} />, path: paths.form('journal'), command: 'form.journal' },
        ]}
      />
    </div>
  );
}
