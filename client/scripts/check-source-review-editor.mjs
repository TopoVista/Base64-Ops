import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {draftInput, inspectDraft, normalizeForTextarea, lineConvention} from '../src/components/source-review-eol.ts';
test('uniform original source round-trips exactly, including BOM, tabs, trailing newline, and Unicode',()=>{
  for(const raw of ['', 'abc', 'a\n', '\ufeffhello\t🙂\nlast\n', '\ufeffa\r\n\t🙂\r\n', 'one\r\ntwo']){
    assert.equal(draftInput(raw, raw, normalizeForTextarea(raw), true),raw);
  }
});
test('native CRLF edits preserve original convention, even after deleting every newline',()=>{
  const original='one\r\ntwo\r\n';
  assert.equal(draftInput(original,original,'one\nthree\n',true),'one\r\nthree\r\n');
  assert.equal(draftInput(original,'one','one\nthree',true),'one\r\nthree');
});
test('mixed and lone CR are read-only; altered candidate EOL is also read-only',()=>{
  for(const original of ['a\r\nb\nc','a\rb']){
    assert.equal(lineConvention(original),'mixed');
    assert.equal(inspectDraft(original,original,true).editable,false);
    assert.equal(inspectDraft(original,original,false).reason,"line-endings");
    assert.equal(draftInput(original,original,'a\nb',true),null);
  }
  assert.equal(draftInput('a\r\nb','a\nb','a\nbc',true),null);
  assert.equal(draftInput('a\nb','a\r\nb','a\nbc',true),null);
});
test('authorization and truncation still gate draft changes; text cannot become markup',()=>{
  assert.equal(draftInput('a\nb','a\nb','a\nchanged',false),null);
  const source=readFileSync(new URL('../src/components/source-review-editor.tsx',import.meta.url),'utf8');
  assert.match(source,/editable && !truncated/);
  assert.match(source,/navigator\.clipboard\.writeText\(value\)/);
  assert.match(source,/aria-label=/);
  assert.match(source,/aria-describedby=/);
  assert.match(source,/\{value\}<\/pre>/);
  assert.doesNotMatch(source,/dangerouslySetInnerHTML|MonacoEditor|https?:\/\//);
  const workspace=readFileSync(new URL('../src/components/ide-workspace.tsx',import.meta.url),'utf8');
  assert.equal((workspace.match(/<SourceReviewEditor originalValue=\{file\.content\}/g)||[]).length,2);
  assert.match(workspace,/editable=\{file\.editable && !file\.truncated\}/);
});
