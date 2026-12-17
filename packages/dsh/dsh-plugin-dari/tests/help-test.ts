import assert from 'node:assert/strict';
import {dariHost} from '@local/dari-model';
import {canonicalManualId, createManuals, createSkillContent} from '../src/help-files.ts';

const manuals = createManuals();
const skill = createSkillContent(manuals);
assert(!manuals.has('help::LOCAL'));
assert.match(manuals.get('ops::time_windows')?.body ?? '', /TimeUnit::Hour/);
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
assert.equal(canonicalManualId('help::NULL_BOUNDS'), 'syntax::query_remote!');
assert.equal(canonicalManualId('help/remote-relations'), 'ops::connect');
assert.match(manuals.get('ops::truncate')!.body, /faq::INTERMEDIATE_QUERY/);
assert.match(manuals.get('ops::time_bucket')!.body, /HourOfDay/);
assert.doesNotMatch(skill, /help::|query_local!|每个顶层/);
assert(!manuals.has('ops::join'));
assert.deepEqual([...manuals.keys()].filter(id=>/^figures::[A-Z]/.test(id)).sort(),
  [...dariHost.components].map(name=>'figures::'+name).sort());
const listed = [...skill.matchAll(/`(syntax|ops|figures)::\{([^}]+)\}`/g)]
  .flatMap(([, namespace, names]) => names.split(', ').map(name => namespace + '::' + name));
listed.push(...[...skill.matchAll(/^- .* `(faq::[A-Z_]+)`$/gm)].map(match => match[1]));
assert.deepEqual(listed.sort(), [...manuals.keys()].filter(id => !id.startsWith('help::')).sort());
for (const {id, title, body} of manuals.values()) {
  assert(title && body);
  for (const [target] of body.matchAll(/(?:help|syntax|faq|ops|figures)::[A-Za-z_][A-Za-z_0-9]*!?/g)) {
    assert(manuals.has(target), `${id} links to ${target}`);
  }
  assert(body.split('\n').length + 2 <= 100, id);
  if (id.startsWith('faq::')) assert(skill.includes(title), id);
  if (!id.startsWith('help::')) assert(!skill.includes(body), id);
  assert(!body.includes('query_local!'), id);
}
console.log('Guide indexes all references and questions once, and all entry links resolve');
