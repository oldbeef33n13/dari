import assert from 'node:assert/strict';
import {dariHost} from '@local/dari-model';
import {createManuals, createSkillContent} from '../src/help-files.ts';

const manuals = createManuals();
const skill = createSkillContent(manuals);
assert(!manuals.has('help::LOCAL'));
assert.match(manuals.get('help::TIME')?.body ?? '', /TimeUnit::Hour/);
assert(!skill.includes('query_local!'));
assert.match(skill, /group_by/);
assert.match(skill, /\$\.category/);
assert.match(skill, /一个业务问题一份分析稿/);
assert.match(skill, /## 算子清单/);
assert.match(skill, /## 图表清单/);
assert.match(manuals.get('ops::pivot')?.body ?? '', /rows \|> pivot/);
for (const name of ['semi_join', 'anti_join', 'inner_join', 'left_join']) {
  assert(!manuals.has('ops::' + name));
  assert(!skill.includes(name));
}
for (const name of ['connect','exists']) {
  assert.match(manuals.get('ops::' + name)?.body ?? '', /help::REMOTE_RELATIONS/);
}
for (const [chapter, names] of Object.entries({
  LET_BINDING: ['as!'], DATASET: ['from'], UNIONSET: ['from_union!', 'union_all!'],
  WORK_WITH_NONE: ['allow_none', 'deny_none', 'unwrap_or', 'or'],
})) {
  assert(manuals.has('help::' + chapter));
  for (const name of names) assert(manuals.get('ops::' + name)?.body.includes('help::' + chapter), name);
}
assert(!manuals.has('ops::join'));
assert.deepEqual([...manuals.keys()].filter(id=>/^figures::[A-Z]/.test(id)).sort(),
  [...dariHost.components].map(name=>'figures::'+name).sort());
const listed = new Set([...skill.matchAll(/`(help|ops|figures)::\{([^}]+)\}`/g)]
  .flatMap(([, namespace, names]) => names.split(', ').map(name => namespace + '::' + name)));
assert.deepEqual([...listed].sort(), [...manuals.keys()].sort());
const embedded = new Set(['help::RULES', 'help::WORK_METHODS', 'help::OPERATORS', 'help::FIGURES']);
for (const {id, title, body} of manuals.values()) {
  assert(title && body);
  assert(body.split('\n').length + 2 <= 100, id);
  assert(listed.has(id), id);
  if (!embedded.has(id)) assert(!skill.includes(body), id);
  assert(!body.includes('query_local!'), id);
}
console.log('DARI skill and manual catalogs describe the supported query syntax');
