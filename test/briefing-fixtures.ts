// Briefings for the tests: one in the structure the advisor writes now
// (callboard.173's real briefing, rewritten by hand; the developer approved
// it as the reference; its TL;DR is over today's limit, and it is a docs
// task's, so today it is only ever stored), a docs task's of two sections, and
// briefings stored before that structure, which must still show, post, and count.

/** The reference briefing: TL;DR, why, insight, an audience section each, Action Items, the validation addendum. */
export const REFERENCE = [
  '### TL;DR',
  '',
  'A new guide page, `docs/guide/delegate-handoff.md`, walks a developer and a delegate through the lead\'s own record from PR #130: standing instructions, working notes, questions that name no task, and the handoff a fresh session resumes from. Four existing pages link to it, and two of them now separate command authority from standing instructions. It is docs only. The editor ran 16 reader trials across 8 rounds, and in the last round both readers reached every goal. One step in the walkthrough is wrong: see Action Items.',
  '',
  '### Why it exists',
  '',
  'PR #130 kept the lead\'s standing instructions and handoff in Callboard, but nothing told a developer how to audit or revoke an instruction, or told a delegate in a fresh harness how to resume from the handoff. An advisor proposed the guide as I266, and the writer queued it.',
  '',
  '### The key insight',
  '',
  'Two things share the word "grant". A **delegation** (`delegate add`) gives a lead authority over commands. A **standing instruction** is a record of what you told it, and adding or ending one never changes what the lead may do.',
  '',
  '### If you run leads across workspaces',
  '',
  'You can now audit and revoke a lead\'s standing instructions, and answer its task-less questions, by following one page.',
  '',
  '### If you are a delegate resuming in another harness',
  '',
  'The guide names every handoff section and has a table of what each run shows.',
  '',
  '### Action Items',
  '',
  '**Review a mistake in the walkthrough**',
  '- `delegate-handoff.md:67`, Step 4, says to press `i` to edit your answer. The answer box already has focus, so `i` types a literal "i". Send it back for a one-sentence fix, or leave it for a later cleanup.',
  '',
  '**Review judgment calls**',
  '- The walkthrough is a separate operator page, rather than growing `delegation.md` in place. Accept, or ask for it to be merged in.',
  '',
  '**Read for yourself**',
  '- `delegate-handoff.md:11-25`: the delegation-versus-instruction distinction. Is it clear, or too dense?',
  '',
  '### Addendum: validation (optional)',
  '',
  '- **Checked against** `callboard@0c4e016`. All 28 pinned source links resolve.',
  '- **Reader trials:** 16 trials across editor rounds 1-15.',
].join('\n').replaceAll('### ', '## ');

/** The reference's TL;DR, as one line. */
export const REFERENCE_TLDR = REFERENCE.split('## TL;DR\n\n')[1]!.split('\n')[0]!;

/** A code change's briefing as the advisor wrote it before the new structure, each section's body named for it. */
export const OLD_CODE = [
  ['Why it exists', 'WHY-OLD'],
  ['The key insight', 'INSIGHT-OLD'],
  ['What changed, as behavior', 'BEHAVIOR-OLD, the first paragraph.\n\nA second paragraph.'],
  ['Judgment calls', 'JUDGMENT-OLD: three tries, not five.'],
  ['Correctness assurance', 'ASSURANCE-OLD'],
  ['Risks and what to watch', 'RISKS-OLD'],
  ["Questions the advisor couldn't settle", 'OPEN-OLD: is three enough?'],
  ['What collaborators need to know', 'SUGGESTED-BODY-OPENING'],
].map(([h, b]) => `## ${h}\n${b}`).join('\n\n');

/** A docs task's briefing as the advisor wrote it before the new structure. */
export const OLD_DOCS = [
  ['What the docs now say, and for whom', 'SAYS-OLD'],
  ['What they were checked against', 'AGAINST-OLD'],
  ['The reader trials', 'TRIALS-OLD'],
  ['The text-only and skills checks', 'CHECKS-OLD'],
  ['What to read yourself', 'YOURS-OLD'],
  ["Questions the advisor couldn't settle", 'None.'],
  ['What collaborators need to know', 'SUGGESTED-BODY-OPENING'],
].map(([h, b]) => `## ${h}\n${b}`).join('\n\n');

/** A docs task's briefing as the advisor writes it now: Summary and Action Items. */
export function docsBriefing(o: { summary?: string; actions?: string } = {}): string {
  return `## Summary\n${o.summary ?? 'SUMMARY-NEW: the guide now says when to wait.'}\n\n## Action Items\n${o.actions ?? '**Read for yourself**\n- READ-NEW: the recovery steps. Read them.'}`;
}

/** A code change's briefing in the new structure, built from its parts: each section's body names it. */
export function briefing(o: { tldr?: string; actions?: string; validation?: string; audiences?: string[] } = {}): string {
  return [
    `## TL;DR\n${o.tldr ?? 'TLDR-NEW: the idea and the work.'}`,
    '## Why it exists\nWHY-NEW',
    '## The key insight\nINSIGHT-NEW',
    ...(o.audiences ?? ['If you run leads']).map((a) => `## ${a}\nAUDIENCE-NEW for ${a}.`),
    `## Action Items\n${o.actions ?? '**Review judgment calls**\n- JUDGMENT-NEW: three tries. Accept, or overrule.'}`,
    `## Addendum: validation (optional)\n${o.validation ?? 'VALIDATION-NEW: tested at abc123.'}`,
  ].join('\n\n');
}
