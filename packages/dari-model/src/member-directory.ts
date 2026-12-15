export type DirectoryMember = {kind: 'dimension' | 'measure'; symbol: string; type: string; label?:string; observation?:boolean; badges?: readonly string[]};

export function memberRole(member: Pick<DirectoryMember, 'kind' | 'observation'>) {
  return member.kind === 'measure' || member.observation ? 'measure' : 'attribute';
}

export function memberDirectory(dataset: string, members: readonly DirectoryMember[], level: number, matched = false, notes: readonly string[] = []): string[] {
  if (!members.length) return [];
  const heading = '#'.repeat(level);
  const lines = [heading + ' `' + dataset + '::*`' + (matched ? ' · 命中成员' : ''), '',
    '将 `*` 替换为成员名即可传给 info，例如 `' + dataset + '::' + members[0].symbol + '`。'];
  if (notes.length) lines.push('', ...notes);
  for (const kind of ['attribute', 'measure'] as const) {
    const entries = members.filter(member => memberRole(member) === kind).sort((a, b) => a.symbol.localeCompare(b.symbol));
    if (!entries.length) continue;
    lines.push('', heading + '# ' + kind + 's', '', ...entries.map(member => '- `' + member.symbol + ': ' + member.type + '`' + (member.observation?' · 单次观测':'') + (member.badges?.length ? ' · ' + member.badges.join('、') : '')+(member.label && member.label!==member.symbol?' · '+member.label.replace(/[\r\n`]/g,' '):'')));
  }
  if(members.some(m=>m.observation))lines.push('', '单次观测按采样记录取值。同一对象同一天可有多次观测，按日等权时先按对象和自然日求日均。');
  return lines;
}
