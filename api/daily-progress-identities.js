'use strict';

function normalize(value) {
    return String(value || '').toLowerCase().replace(/^m\/s\.?\s*/i, '')
        .replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
}

// Preserve registered IDs exactly. Resolve a historical spelling/name only
// when the directory points to one contractor; never guess between matches.
function createResolver(directory) {
    const exact = new Set(), candidates = new Map();
    for (const entry of directory || []) {
        const id = String(entry.id || '').trim();
        if (!id) continue;
        exact.add(id);
        for (const value of [id, entry.name || entry.firmName]) {
            const key = normalize(value);
            if (!key) continue;
            if (!candidates.has(key)) candidates.set(key, new Set());
            candidates.get(key).add(id);
        }
    }
    function inspect(value) {
        const id = String(value || '').trim();
        if (exact.has(id)) return { id, canonicalId: id, status: 'exact', candidates: [id] };
        const matches = [...(candidates.get(normalize(id)) || [])];
        return { id, canonicalId: matches.length === 1 ? matches[0] : id,
            status: matches.length === 1 ? 'alias' : matches.length > 1 ? 'ambiguous' : 'unknown', candidates: matches };
    }
    return { inspect, resolve: value => inspect(value).canonicalId };
}

let resolver;
function canonicalContractorId(value) {
    if (!resolver) {
        const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
        const sandbox = { window: {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/data/default-contractors.js'), 'utf8'), sandbox);
        resolver = createResolver(sandbox.window.defaultContractorsList || sandbox.window.DefaultContractors || []);
    }
    return resolver.resolve(value);
}

module.exports = { normalize, createResolver, canonicalContractorId };
