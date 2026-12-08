import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { forageFetcher } from '../../dist/index.js';

test('the real fetcher refuses loopback and metadata addresses even when a server is listening', async () => {
  let hits = 0;
  const server = createServer((_req, res) => { hits += 1; res.end('<p>secret</p>'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const fetcher = forageFetcher({ userAgent: 'drops-test/0 (+https://example.com/contact)', respectRobots: false });
    const local = await fetcher(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(local.ok, false);
    assert.match(local.error, /egress/i);
    const metadata = await fetcher('http://169.254.169.254/latest/meta-data/');
    assert.equal(metadata.ok, false);
    assert.equal(hits, 0, 'no request reached the private listener');
    assert.deepEqual(await fetcher('file:///etc/passwd'), { ok: false, error: 'Only http and https pages can be read.' });
  } finally {
    server.close();
  }
});
