import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EgressProxy, isPrivateAddress } from '../src/env/proxy.ts';

// IPv6 transition addresses carry an IPv4 destination: an allowlisted host whose (attacker-
// controlled) AAAA record is 6to4 / NAT64 / hex-spelled v4-mapped must not reach 10.x,
// 127.x or the 169.254.169.254 metadata endpoint through the egress proxy.
const EMBEDDED = ['2002:0a00:0001::', '2002:a9fe:a9fe::', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '::ffff:7f00:1', '::ffff:a9fe:a9fe'];

test('isPrivateAddress: 6to4 / NAT64 / hex v4-mapped addresses embedding a private IPv4 are private', () => {
  for (const a of EMBEDDED) assert.equal(isPrivateAddress(a), true, a);
});

test('isPrivateAddress control: public v4/v6 (incl. 6to4 of a public v4) stay public', () => {
  for (const a of ['8.8.8.8', '2001:4860:4860::8888', '2606:4700:4700::1111', '2002:0808:0808::', '64:ff9b::808:808', '::ffff:8.8.8.8']) assert.equal(isPrivateAddress(a), false, a);
  for (const a of ['127.0.0.1', '::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '169.254.169.254']) assert.equal(isPrivateAddress(a), true, a);
});

test('EgressProxy refuses an allowlisted host whose AAAA record tunnels to a private IPv4', async () => {
  for (const a of EMBEDDED) {
    const proxy = new EgressProxy({ policy: { mode: 'allowlist', allow: ['example.com'] }, resolve: async () => [a] });
    const d = await proxy.decide('example.com', 443, 'CONNECT');
    assert.equal(d.allowed, false, `${a}: ${d.reason}`);
    assert.match(d.reason, /private address/);
  }
  const ok = new EgressProxy({ policy: { mode: 'allowlist', allow: ['example.com'] }, resolve: async () => ['2606:4700:4700::1111'] });
  assert.equal((await ok.decide('example.com', 443, 'CONNECT')).allowed, true);
});
