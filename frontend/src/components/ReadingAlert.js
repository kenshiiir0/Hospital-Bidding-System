'use client';

import { isLowAccuracy, LOW_ACCURACY } from '@/lib/readingAccuracy.mjs';
import { toCheckText } from '@/lib/toCheck.mjs';

// The "Check reading" alert (user, 2026-11-13): a tender whose documents were read at LOW_ACCURACY (70%) or below,
// both portals (lib/readingAccuracy.mjs). The percentage itself is not shown anywhere else; only these show it.
// Nothing while scanned files are still being read (OCR): the row says "Reading scans (OCR)" then.
// The "to check" label (user, 2026-12-02: "How can I check if I do not know what to check?"): a tender with molecules
// of ours that have no complete line (lib/toCheck.mjs), at any accuracy, both portals.

const tip = (accuracy) => `Reading accuracy ${accuracy.percent}% (alert at ${LOW_ACCURACY}% or below). ${accuracy.reasons.join(' · ')}`;

/** On a list row (Bid Match, Screened Tenders), under the documents count */
export function ReadingAlertTag({ accuracy, reading = false }) {
  if (reading || !isLowAccuracy(accuracy)) return null;
  return (
    <span title={tip(accuracy)} className="mt-0.5 inline-flex items-center gap-1 rounded-full border border-[#B3312C]/25 bg-[#B3312C]/6 px-2 py-0.5 text-[11px] font-semibold text-[#B3312C]">
      <span aria-hidden>⚠</span> Check reading
    </span>
  );
}

/** On a list row, under the documents count: how many molecules of ours have no complete line (toCheck: lib/toCheck.mjs) */
export function ToCheckTag({ toCheck, reading = false }) {
  if (reading || !toCheck?.length) return null;
  return (
    <span
      title={`No complete line (Qty and ABC) for: ${toCheckText(toCheck)}. Open View details to see the lines and their files.`}
      className="mt-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#B26A00]/30 bg-[#B26A00]/8 px-2 py-0.5 text-[11px] font-semibold text-[#8A5200]"
    >
      <span aria-hidden>⚠</span> {toCheck.length} to check
    </span>
  );
}

/** In View details, at the top of the Molecule tracker: what to check against the documents */
export function ReadingAlertBox({ accuracy, reading = false }) {
  if (reading || !isLowAccuracy(accuracy)) return null;
  return (
    <div role="alert" className="mb-3 rounded-xl border border-[#B3312C]/25 bg-[#B3312C]/6 p-3 text-xs">
      <p className="font-semibold text-[#B3312C]">
        ⚠ Check reading: the documents were read at {accuracy.percent}% accuracy
      </p>
      <p className="mt-0.5 text-black/62">Compare the lines below with the documents before using them.</p>
      {accuracy.reasons.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-black/80">
          {accuracy.reasons.map((r) => (
            <li key={r} className="break-words">
              {r}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const WHY_TEXT = {
  'no ABC': 'its line has a quantity and no ABC',
  'no Qty': 'its line has no quantity',
  'named in the text only': 'named in the files’ text, no table line read',
  'named by the notice only': 'named by the notice, no line in the files',
};

/** In View details, above the Molecule tracker: the molecules of ours with no complete line, one by one */
export function ToCheckBox({ toCheck, reading = false }) {
  if (reading || !toCheck?.length) return null;
  return (
    <div role="status" className="mb-3 rounded-xl border border-[#B26A00]/30 bg-[#B26A00]/8 p-3 text-xs">
      <p className="font-semibold text-[#8A5200]">
        ⚠ {toCheck.length} molecule{toCheck.length > 1 ? 's' : ''} of ours with no complete line (Qty and ABC)
      </p>
      <p className="mt-0.5 text-black/62">Nothing is hidden: each one is listed below with its line and its file. Check them against the documents.</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-black/80">
        {toCheck.map((c) => (
          <li key={c.product} className="break-words">
            <span className="font-medium">{c.product}</span>: {WHY_TEXT[c.why] || c.why}
            {c.line ? <span className="text-black/62"> — “{c.line.slice(0, 90)}”</span> : null}
            {c.source && c.line ? <span className="text-black/46"> ({String(c.source).split(', ').slice(-2).join(', ')})</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
