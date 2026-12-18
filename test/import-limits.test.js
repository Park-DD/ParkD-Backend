const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const stage = require('../stage-signs');
const preview = require('../import-worker');
const { prepare } = require('../import-storage');

test('worker timeout, field, record and disk quotas reject incomplete staging',async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'quota-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const profile = require('../sign-profiles/austin.json');
  const input = path.join(root,'input.csv');
  fs.writeFileSync(input,profile.headers.join(',')+'\n'+profile.headers.map(()=> 'long value').join(','));
  let i=0;
  for(const limits of [{field:2},{record:2},{outputBytes:2}])
    await assert.rejects(stage(input,path.join(root,String(++i)),profile,[],new Set(),[],limits),
      e => ['PREVIEW_LIMIT','CSV_MAX_RECORD_SIZE'].includes(e.code));
  await assert.rejects(preview({input,output:path.join(root,'timeout'),profile},1),
    e => e.code === 'PREVIEW_LIMIT');
  const expired = fs.mkdtempSync(path.join(root,'job-'));
  const active = fs.mkdtempSync(path.join(root,'job-'));
  fs.utimesSync(expired,1,1);
  prepare(root);
  assert.equal(fs.existsSync(expired),false);
  assert.equal(fs.existsSync(active),true);
  assert.equal(fs.existsSync(input),true);
});
