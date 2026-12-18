const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('../test-support/http-request');
const install = require('../transport');
const env = {NODE_ENV:'production',PARKD_WEB_ORIGINS:'https://app.example.test'};

test('production requires explicit HTTPS origins and ignores untrusted forwarding', async () => {
  assert.throws(() => install(express(),{NODE_ENV:'production'}));
  assert.throws(() => install(express(),{...env,PARKD_WEB_ORIGINS:'http://localhost'}));
  const app = express();
  install(app,env);
  app.get('/health',(_,res) => res.sendStatus(200));
  assert.equal((await request(app,'/api',{headers:{'X-Forwarded-Proto':'https'}})).status,403);
  assert.equal((await request(app,'/health')).status,200);
});

test('TLS permits native calls and allowed preflight only', async () => {
  const app = express();
  app.use((req,res,next) => { req.socket.encrypted = true; next(); });
  install(app,env);
  app.get('/api',(_,res) => res.sendStatus(200));
  const native = await request(app,'/api');
  assert.equal(native.status,200);
  assert.equal(native.headers.get('access-control-allow-origin'),null);
  for (const Origin of ['null','https://app.example.test.invalid','http://localhost:8081','http://127.0.0.1']) {
    for (const method of ['GET','OPTIONS']) {
      const denied = await request(app,'/api',{method,headers:{Origin}});
      assert.equal(denied.status,403);
      assert.equal(denied.headers.get('access-control-allow-origin'),null);
    }
  }
  assert.equal((await request(app,'/api',{headers:{Origin:'https://other.example.test'}})).status,403);
  const res = await request(app,'/api',{method:'OPTIONS',headers:{Origin:env.PARKD_WEB_ORIGINS}});
  assert.equal(res.headers.get('access-control-allow-origin'),env.PARKD_WEB_ORIGINS);
});

test('development permits only exact loopback hosts by default', async () => {
  const app = express();
  install(app,{NODE_ENV:'development'});
  app.get('/api',(_,res) => res.sendStatus(200));
  for (const Origin of ['http://localhost:8081','http://127.0.0.1']) {
    const res = await request(app,'/api',{headers:{Origin}});
    assert.equal(res.headers.get('access-control-allow-origin'),Origin);
  }
  assert.equal((await request(app,'/api',{headers:{Origin:'http://localhost.invalid'}})).status,403);
});
