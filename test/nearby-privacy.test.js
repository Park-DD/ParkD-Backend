const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('../test-support/http-request');
const { ParkingSign } = require('../models');

test('nearby accepts numeric coordinates only in a validated body and prevents caching', async t => {
  const app = express();
  app.use(express.json(), require('../routes/parking'));
  const lookup = t.mock.method(ParkingSign,'findAll',async () => []);
  const url = '/parking-signs/nearby';
  const query = url+'?latitude=0&longitude=0';
  assert.equal((await request(app,query)).status,404);
  assert.equal((await request(app,query,{method:'POST'})).status,400);
  for (const body of [{latitude:false,longitude:0},{latitude:91,longitude:0},{latitude:0,longitude:-181}]) {
    assert.equal((await request(app,url,{method:'POST',body})).status,400);
  }
  assert.equal(lookup.mock.callCount(),0);
  const res = await request(app,url,{method:'POST',body:{latitude:0,longitude:0}});
  assert.equal(res.status,200);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(lookup.mock.callCount(),1);
});
