// Overdue notices emailed to members. Plain text; one notice per member listing all their late items.
import { diffDays } from './dates.mjs';
import { projectedFine } from './fines.mjs';
import { formatMemberId } from './members.mjs';
import { formatMoney, sumCents } from './money.mjs';

/** Days past due at which the first reminder, the second reminder and the final notice go out. */
export const STAGES = [
  { after: 1, subject: 'Reminder: items due back' },
  { after: 14, subject: 'Second reminder: items overdue' },
  { after: 28, subject: 'Final notice: overdue items' },
];

export function stageFor(days) {
  let stage = null;
  for (const s of STAGES) if (days >= s.after) stage = s;
  return stage;
}

/** Notices for every member with overdue loans on `asOf`: [{ memberId, to, subject, body }], by member id. */
export function overdueNotices(library, asOf) {
  const byMember = new Map();
  for (const loan of library.overdue(asOf)) {
    const list = byMember.get(loan.memberId) ?? [];
    list.push(loan);
    byMember.set(loan.memberId, list);
  }
  const notices = [];
  for (const memberId of [...byMember.keys()].sort((a, b) => a - b)) {
    const member = library.members.get(memberId);
    const items = byMember.get(memberId).map((loan) => {
      const book = library.catalog.get(loan.isbn);
      const days = diffDays(loan.due, asOf);
      return { title: book.title, due: loan.due, days, fine: projectedFine(book.kind, loan.due, asOf) };
    });
    const worst = Math.max(...items.map((i) => i.days));
    const stage = stageFor(worst);
    if (!stage) continue;
    const body = [
      `Dear ${member.name} (${formatMemberId(member.id)}),`,
      '',
      'The following items are overdue:',
      ...items.map((i) => `  - ${i.title}, due ${i.due} (${i.days} days late)`),
      '',
      `Fines so far: ${formatMoney(sumCents(items.map((i) => i.fine)))}`,
      'Please return them as soon as you can.',
    ].join('\n');
    notices.push({ memberId, to: member.email, subject: stage.subject, body });
  }
  return notices;
}
