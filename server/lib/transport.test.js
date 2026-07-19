import assert from 'node:assert/strict';
import test from 'node:test';
import { isTrustedOrigin, isTrustedRequestContext } from './transport.js';

test('trusted origin policy accepts native clients and exact loopback hosts', () => {
  assert.equal(isTrustedOrigin(undefined), true);
  assert.equal(isTrustedOrigin('http://localhost:5173'), true);
  assert.equal(isTrustedOrigin('https://127.0.0.1:8443'), true);
  assert.equal(isTrustedOrigin('http://[::1]:5173'), true);
});

test('trusted origin policy rejects lookalike and opaque browser origins', () => {
  assert.equal(isTrustedOrigin('https://localhost.example.com'), false);
  assert.equal(isTrustedOrigin('null'), false);
  assert.equal(isTrustedOrigin('file://localhost/app.html'), false);
});

test('trusted origin policy permits only exact configured origins', () => {
  const options = { allowedOrigins: 'https://atlas.internal, http://192.168.1.10:5173' };
  assert.equal(isTrustedOrigin('https://atlas.internal', options), true);
  assert.equal(isTrustedOrigin('https://atlas.internal.evil', options), false);
  assert.equal(isTrustedOrigin('http://192.168.1.10:5173', options), true);
  assert.equal(isTrustedOrigin('http://192.168.1.10:5174', options), false);
});

test('requests without Origin reject cross-site browser fetch metadata but allow native clients', () => {
  assert.equal(isTrustedRequestContext({}), true);
  assert.equal(isTrustedRequestContext({ fetchSite: 'same-origin' }), true);
  assert.equal(isTrustedRequestContext({ fetchSite: 'none' }), true);
  assert.equal(isTrustedRequestContext({ fetchSite: 'cross-site' }), false);
  assert.equal(isTrustedRequestContext({ fetchSite: 'same-site' }), false);
});
