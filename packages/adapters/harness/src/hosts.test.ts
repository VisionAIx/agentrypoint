import { describe, expect, test } from 'vitest';
import { HostChecker } from './hosts.ts';

function checker(records: Record<string, string[]>, allowLocalhost = false) {
  const asked: string[] = [];
  const hosts = new HostChecker({
    allowLocalhost,
    lookup: async (host) => {
      asked.push(host);
      const found = records[host];
      if (!found) throw new Error('ENOTFOUND');
      return found;
    },
  });
  return { hosts, asked };
}

describe('HostChecker', () => {
  test('a literal public address is allowed without a lookup', async () => {
    const { hosts, asked } = checker({});
    expect(await hosts.check('93.184.216.34')).toEqual({ allowed: true, addresses: ['93.184.216.34'] });
    expect(asked).toEqual([]);
  });

  test('literal private, link-local, unique-local and metadata addresses are refused', async () => {
    const { hosts } = checker({});
    expect(await hosts.check('10.0.0.1')).toEqual({ allowed: false, kind: 'private', address: '10.0.0.1' });
    expect(await hosts.check('169.254.169.254')).toMatchObject({ allowed: false, kind: 'metadata' });
    expect(await hosts.check('[fd00::1]')).toMatchObject({ allowed: false, kind: 'unique-local' });
    expect(await hosts.check('[fe80::1]')).toMatchObject({ allowed: false, kind: 'link-local' });
    expect(await hosts.check('metadata.google.internal')).toMatchObject({ allowed: false, kind: 'metadata' });
  });

  test('a name is resolved, and allowed only when every address it resolves to is public', async () => {
    const { hosts } = checker({
      'shop.example': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
      'inside.example': ['10.1.2.3'],
      'mixed.example': ['93.184.216.34', '169.254.169.254'],
      'mapped.example': ['::ffff:192.168.0.10'],
    });
    expect(await hosts.check('shop.example')).toEqual({
      allowed: true,
      addresses: ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
    });
    expect(await hosts.check('inside.example')).toEqual({
      allowed: false,
      kind: 'private',
      address: '10.1.2.3',
    });
    expect(await hosts.check('mixed.example')).toEqual({
      allowed: false,
      kind: 'metadata',
      address: '169.254.169.254',
    });
    expect(await hosts.check('mapped.example')).toMatchObject({ allowed: false, kind: 'private' });
  });

  test('a name that does not resolve is refused, not waved through', async () => {
    const { hosts } = checker({});
    expect(await hosts.check('nowhere.example')).toEqual({
      allowed: false,
      kind: 'unresolved',
      address: null,
    });
  });

  test('a name that resolves to nothing is refused', async () => {
    const { hosts } = checker({ 'empty.example': [] });
    expect(await hosts.check('empty.example')).toMatchObject({ allowed: false, kind: 'unresolved' });
  });

  test('localhost is refused unless allowLocalhost is set', async () => {
    const { hosts } = checker({ localhost: ['127.0.0.1'] });
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(await hosts.check(host), host).toMatchObject({ allowed: false, kind: 'loopback' });
    }
  });

  test('allowLocalhost lets through localhost, 127.0.0.1 and ::1, and nothing else', async () => {
    const { hosts } = checker({ localhost: ['127.0.0.1', '::1'], 'rebound.example': ['127.0.0.1'] }, true);
    expect(await hosts.check('127.0.0.1')).toEqual({ allowed: true, addresses: ['127.0.0.1'] });
    expect(await hosts.check('[::1]')).toEqual({ allowed: true, addresses: ['::1'] });
    expect(await hosts.check('localhost')).toEqual({ allowed: true, addresses: ['127.0.0.1', '::1'] });
    expect(await hosts.check('127.0.0.2')).toMatchObject({ allowed: false, kind: 'loopback' });
    expect(await hosts.check('app.localhost')).toMatchObject({ allowed: false, kind: 'loopback' });
    expect(await hosts.check('rebound.example')).toMatchObject({ allowed: false, kind: 'loopback' });
    expect(await hosts.check('10.0.0.1')).toMatchObject({ allowed: false, kind: 'private' });
    expect(await hosts.check('169.254.169.254')).toMatchObject({ allowed: false, kind: 'metadata' });
  });

  test('answers are cached for the life of a run, so a name is looked up once', async () => {
    const { hosts, asked } = checker({ 'shop.example': ['93.184.216.34'] });
    await hosts.check('shop.example');
    await hosts.check('SHOP.example.');
    await hosts.check('shop.example');
    expect(asked).toEqual(['shop.example']);
  });

  test('a host can be refused for the rest of the run', async () => {
    const { hosts } = checker({ 'shop.example': ['93.184.216.34'] });
    expect((await hosts.check('shop.example')).allowed).toBe(true);
    hosts.refuse('shop.example', 'private', '10.0.0.9');
    expect(await hosts.check('shop.example')).toEqual({
      allowed: false,
      kind: 'private',
      address: '10.0.0.9',
    });
  });
});
