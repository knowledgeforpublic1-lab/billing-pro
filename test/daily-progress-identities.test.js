'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createResolver, canonicalContractorId } = require('../api/daily-progress-identities');
const { audit } = require('../scripts/audit-daily-progress-identities');

test('contractor directory resolves unique historical IDs for every contractor, not only Parth', () => {
    const resolver = createResolver([{ id: 'parth_enterpeises', name: 'Parth Enterprises' }, { id: 'new_team_123', name: 'New Team' }]);
    assert.equal(resolver.resolve('parthenterises'), 'parth_enterpeises');
    assert.equal(resolver.resolve('M/s New Team'), 'new_team_123');
    assert.equal(resolver.resolve('new_team_123'), 'new_team_123');
    assert.equal(canonicalContractorId('parthenterises'), 'parth_enterpeises');
});

test('registered identities, ambiguous names and unknown contractors never get silently merged', () => {
    const resolver = createResolver([{ id: 'firm-one', name: 'Same Name' }, { id: 'firm-two', name: 'Same Name' }, { id: 'firm_one', name: 'Different Work Order' }]);
    assert.equal(resolver.resolve('firm_one'), 'firm_one');
    assert.equal(resolver.resolve('firm-one'), 'firm-one');
    assert.equal(resolver.inspect('Same Name').status, 'ambiguous');
    assert.equal(resolver.resolve('Same Name'), 'Same Name');
    assert.equal(resolver.inspect('Brand New Contractor').status, 'unknown');
});

test('identity audit counts affected contractors and all legacy material rows without changing stored reports', () => {
    const rows = [{ contractorId: 'parthenterises', quantities: { 15: 2, 16: 3 } }, { contractorId: 'parth_enterpeises', quantities: { 15: 7 } }];
    const before = structuredClone(rows);
    const result = audit([{ id: 'parth_enterpeises', name: 'Parth Enterprises' }], rows);
    assert.equal(result.affectedContractors, 1);
    assert.equal(result.legacyReports, 1);
    assert.equal(result.aliases[0].materialRows, 2);
    assert.deepEqual(rows, before);
});
