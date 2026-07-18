import test from 'node:test';
import assert from 'node:assert/strict';
import { rankGraphItems, searchText } from '../../src/lib/graphSearch.js';

const items = [
  { id: 'entry', title: 'main.ts', path: 'src/main.ts', kind: 'TypeScript', searchText: searchText('入口与装配', ['bootstrapApp']) },
  { id: 'service', title: 'OrderService.ts', path: 'src/domain/OrderService.ts', kind: 'TypeScript', searchText: searchText('订单状态编排', ['createOrder', 'cancelOrder']) },
];

test('graph search retrieves paths, AI roles, and extracted symbols', () => {
  assert.equal(rankGraphItems(items, 'domain')[0].id, 'service');
  assert.equal(rankGraphItems(items, '订单状态')[0].id, 'service');
  assert.equal(rankGraphItems(items, 'bootstrapApp')[0].id, 'entry');
});

test('graph search supports multi-token and compact fuzzy symbol lookup', () => {
  assert.equal(rankGraphItems(items, 'order service')[0].id, 'service');
  assert.equal(rankGraphItems(items, 'ordrservice')[0].id, 'service');
});
