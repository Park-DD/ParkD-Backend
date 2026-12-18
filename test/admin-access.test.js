const test = require('node:test');
const assert = require('node:assert/strict');
const guard = require('../admin-access');

test('admin actions require current role and two recent verified factors',async () => {
  async function access(factorAges,method='POST',banned=false) {
    let status;
    await guard(async () => ({publicMetadata:{role:'admin'},banned}))(
      {method,clerkUserId:'tester',factorAges,body:{fva:[0,0]}},
      {set(){},status(n){status=n;return this;},json(){}},()=>{status=200;});
    return status;
  }
  for (const ages of [undefined,[],[1,-1],[1,'0'],[15,0],[0,15],[0,NaN]])
    assert.equal(await access(ages),403);
  assert.equal(await access([0,0],'GET',true),403);
  assert.equal(await access([15,20],'GET'),200);
  assert.equal(await access([14,14],'PATCH'),200);
});
