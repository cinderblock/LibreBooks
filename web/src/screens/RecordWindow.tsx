// A list record's editor window (`/lists/:list/new`, `/lists/:list/:id`): the
// editor for the list, loading the saved record first. Lists without an
// editor yet (sales reps, customer/vendor/job types) say so.

import { Alert } from '@mantine/core';
import { AccountEditor } from '~/forms/records/AccountEditor';
import { ItemEditor } from '~/forms/records/ItemEditor';
import { NameEditor } from '~/forms/records/NameEditor';
import { PayrollItemEditor } from '~/forms/records/PayrollItemEditor';
import { ClassEditor, PaymentMethodEditor, SalesTaxCodeEditor, TermsEditor } from '~/forms/records/SmallListEditors';
import { RecordLoader } from '~/forms/useRecordForm';
import { useWindow } from '~/windows/WindowsProvider';

export function RecordWindow() {
  const win = useWindow();
  const params = win.desc.params;
  const list = params.list ?? '';
  const id = params.recordId ?? null;
  switch (list) {
    case 'accounts':
      return <RecordLoader list="accounts" recordId={id} render={(saved) => <AccountEditor saved={saved} params={params} />} />;
    case 'entities':
      return <RecordLoader list="entities" recordId={id} render={(saved) => <NameEditor saved={saved} params={params} />} />;
    case 'items':
      return <RecordLoader list="items" recordId={id} render={(saved) => <ItemEditor saved={saved} params={params} />} />;
    case 'classes':
      return <RecordLoader list="classes" recordId={id} render={(saved) => <ClassEditor saved={saved} params={params} />} />;
    case 'terms':
      return <RecordLoader list="terms" recordId={id} render={(saved) => <TermsEditor saved={saved} params={params} />} />;
    case 'payment-methods':
      return <RecordLoader list="payment-methods" recordId={id} render={(saved) => <PaymentMethodEditor saved={saved} params={params} />} />;
    case 'sales-tax-codes':
      return <RecordLoader list="sales-tax-codes" recordId={id} render={(saved) => <SalesTaxCodeEditor saved={saved} params={params} />} />;
    case 'payroll-items':
      return <RecordLoader list="payroll-items" recordId={id} render={(saved) => <PayrollItemEditor saved={saved} params={params} />} />;
    default:
      return <Alert m="md">There's no editor for the "{list}" list yet.</Alert>;
  }
}
