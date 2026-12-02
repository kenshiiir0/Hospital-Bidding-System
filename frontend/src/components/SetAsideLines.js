import ResponsiveTable from '@/components/ResponsiveTable';
import { SourceLinks } from '@/components/DocumentsPanel';
import { asWritten } from '@/lib/opportunityWorkbook';

const WHY = { 'no quantity': 'No Qty', 'no ABC': 'No ABC' };

// Lines naming our products that the reader set aside because their quantity or their ABC is missing (psDocs.mjs
// outside_table with a why). They were counted by the Check reading alert and shown nowhere (user 2026-12-02, PS
// 152191: "It says that the suspicious one is ondansetron but when I check the list of molecules in that tender,
// there is nothing"). Listed under the tracker, as written, with their file; never in the totals or the Excel.
export default function SetAsideLines({ outside, documents, bucket, tenderRef, source }) {
  const rows = (outside || []).filter((o) => o.why && (o.our_products || []).length);
  if (!rows.length) return null;
  return (
    <div className="mt-4">
      <p className="mb-1 text-xs font-semibold text-black/80">Lines without Qty or ABC ({rows.length})</p>
      <p className="mb-2 text-xs text-black/62">
        These lines name our products but the document gives no quantity or no ABC on them (often a second copy of the list, such as a delivery schedule). They are not counted in the lines above or in the Excel: check them against the file.
      </p>
      <ResponsiveTable
        size="xs"
        rows={rows}
        columns={[
          { label: 'Molecule', title: true, render: (o) => <span className="font-medium text-black/80">{o.our_products.join(', ')}</span> },
          { label: 'Missing', nowrap: true, render: (o) => WHY[o.why] || o.why },
          { label: 'As written', wide: true, render: (o) => <span className="text-black/62">{asWritten(o.line)}</span> },
          { label: 'Source', wide: true, render: (o) => <SourceLinks item={o} documents={documents} bucket={bucket} tenderRef={tenderRef} source={source} /> },
        ]}
      />
    </div>
  );
}
