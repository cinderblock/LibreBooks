// Placeholder rows for a table whose data is still on its way, so an empty
// table reads as "loading" rather than "nothing here".

import { Skeleton, Table } from '@mantine/core';

export function LoadingRows({ cols, rows = 4 }: { cols: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <Table.Tr key={r} aria-hidden data-loading-row>
          {Array.from({ length: cols }, (_, c) => (
            <Table.Td key={c}>
              <Skeleton h={12} my={4} radius="sm" w={c === 0 ? '70%' : '45%'} />
            </Table.Td>
          ))}
        </Table.Tr>
      ))}
    </>
  );
}
