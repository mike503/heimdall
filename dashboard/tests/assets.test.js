import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assetUrl, clearAssetCache } from '../libraries/assets.js';

describe('assetUrl', () => {
  it('appends content hash query', () => {
    clearAssetCache();
    const root = join(tmpdir(), `heimdall-assets-${Date.now()}`);
    mkdirSync(join(root, 'css'), { recursive: true });
    const file = join(root, 'css', 'heimdall.css');
    writeFileSync(file, 'body{color:red}');
    const a = assetUrl(root, '/css/heimdall.css');
    assert.match(a, /^\/css\/heimdall\.css\?v=[a-f0-9]{10}$/);
    const b = assetUrl(root, '/css/heimdall.css');
    assert.equal(a, b);
    writeFileSync(file, 'body{color:blue}');
    clearAssetCache();
    const c = assetUrl(root, '/css/heimdall.css');
    assert.notEqual(a, c);
    rmSync(root, { recursive: true, force: true });
  });
});
