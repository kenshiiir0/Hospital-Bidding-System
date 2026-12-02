import ResponsiveTable from '@/components/ResponsiveTable';
import { SourceLinks } from '@/components/DocumentsPanel';
import { asWritten } from '@/lib/opportunityWorkbook';
import { setAsideLines, textMentions } from '@/lib/toCheck.mjs';

const WHY = { 'no quantity': 'No Qty', 'no ABC': 'No ABC' };

// Everything in a tender's files that names our products and is not a complete line (user 2026-12-02, PS 152191: "It
// says that the suspicious one is ondansetron but when I check the list of molecules in that tender, there is
// nothing ... Please show them all and do not hide them. We might miss important and valuable offers"):
// 1. the table lines the reader set aside because their quantity or their ABC is missing (psDocs.mjs outside_table
//    with a why), each marked: its molecule is priced on a line above (a copy of the list: Technical Specifications,
//    a delivery schedule), or it is priced nowhere (to check);
// 2. the lines of the files' text, outside any table, that name our products (specifications, terms): folded.
// Never in the totals. done: the molecules with a complete line (lib/toCheck.mjs tenderGaps).
export default function SetAsideLines({ outside, done, documents, bucket, tenderRef, source }) {
  const lines = setAsideLines(outside);
  const mentions = textMentions(outside);
  if (!lines.length && !mentions.length) return null;
  const priced = (o) => (o.our_products || []).every((p) => done?.has(p));
  // Priced nowhere first: those are the ones to check
  const rows = [...lines].sort((a, b) => Number(priced(a)) - Number(priced(b)));
  const open = mentions.filter((o) => !priced(o));
  const linkTo = (o) => <SourceLinks item={o} documents={documents} bucket={bucket} tenderRef={tenderRef} source={source} />;
  return (
    <>
      {rows.length > 0 && (
        <div className="mt-4">
          <p className="mb-1 text-xs font-semibold text-black/80">Lines without Qty or ABC ({rows.length})</p>
          <p className="mb-2 text-xs text-black/62">
            These table lines name our products, but the document gives no quantity or no ABC on them. They are shown so nothing is missed, and are not counted in the lines above.
          </p>
          <ResponsiveTable
            size="xs"
            rows={rows}
            columns={[
              { label: 'Molecule', title: true, render: (o) => <span className="font-medium text-black/80">{o.our_products.join(', ')}</span> },
              { label: 'Missing', nowrap: true, render: (o) => WHY[o.why] || o.why },
              {
                label: 'Status',
                render: (o) =>
                  priced(o) ? (
                    <span className="text-black/62">Copy: priced on a line above</span>
                  ) : (
                    <span className="font-medium text-[#8A5200]">Priced nowhere: check the file</span>
                  ),
              },
              { label: 'As written', wide: true, render: (o) => <span className="text-black/62">{asWritten(o.line)}</span> },
              { label: 'Source', wide: true, render: linkTo },
            ]}
          />
        </div>
      )}
      {mentions.length > 0 && (
        <details open={open.length > 0} className="group mt-4 rounded-[14px] border border-[#E2E8F0]">
          <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-2.5 text-xs text-[#12769F] hover:text-[#0E5C7C]">
            <span>
              Also named in the files’ text, outside a table ({mentions.length})
              {open.length > 0 && <span className="ml-1 font-medium text-[#8A5200]">· {open.length} with no line read</span>}
            </span>
            <span className="text-black/46 transition group-open:rotate-180">▾</span>
          </summary>
          <div className="px-4 pb-4">
            <p className="mb-2 text-xs text-black/62">
              Specifications, terms or lists that name our products without a quantity. A molecule named here with no line read may be a row the reader missed: open the file to check.
            </p>
            <ResponsiveTable
              size="xs"
              rows={[...mentions].sort((a, b) => Number(priced(a)) - Number(priced(b)))}
              columns={[
                { label: 'Molecule', title: true, render: (o) => <span className="font-medium text-black/80">{o.our_products.join(', ')}</span> },
                {
                  label: 'Status',
                  render: (o) => (priced(o) ? <span className="text-black/62">Has a line above</span> : <span className="font-medium text-[#8A5200]">No line read: check the file</span>),
                },
                { label: 'As written', wide: true, render: (o) => <span className="text-black/62">{asWritten(o.line)}</span> },
                { label: 'Source', wide: true, render: linkTo },
              ]}
            />
          </div>
        </details>
      )}
    </>
  );
}
