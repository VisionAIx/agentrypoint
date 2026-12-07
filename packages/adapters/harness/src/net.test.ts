import { describe, expect, test } from 'vitest';
import { classifyAddress, classifyHostname, describeKind, isLocalhostName, normaliseHost } from './net.ts';

describe('classifyAddress: IPv4', () => {
  test.each([
    ['8.8.8.8', 'public'],
    ['1.1.1.1', 'public'],
    ['172.15.255.255', 'public'],
    ['172.32.0.1', 'public'],
    ['100.63.255.255', 'public'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['10.0.0.1', 'private'],
    ['10.255.255.255', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.1.1', 'private'],
    ['100.64.0.1', 'private'],
    ['169.254.0.1', 'link-local'],
    ['169.254.169.254', 'metadata'],
    ['169.254.170.2', 'metadata'],
    ['100.100.100.200', 'metadata'],
    ['0.0.0.0', 'reserved'],
    ['192.0.2.10', 'reserved'],
    ['198.18.0.1', 'reserved'],
    ['224.0.0.1', 'reserved'],
    ['255.255.255.255', 'reserved'],
  ])('%s is %s', (address, kind) => {
    expect(classifyAddress(address)).toBe(kind);
  });
});

describe('classifyAddress: IPv6', () => {
  test.each([
    ['2606:4700:4700::1111', 'public'],
    ['2a00:1450:4009:81f::200e', 'public'],
    ['::1', 'loopback'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['::', 'reserved'],
    ['fe80::1', 'link-local'],
    ['fe80::1%eth0', 'link-local'],
    ['febf::1', 'link-local'],
    ['fc00::1', 'unique-local'],
    ['fd12:3456:789a::1', 'unique-local'],
    ['fd00:ec2::254', 'metadata'],
    ['fec0::1', 'private'],
    ['ff02::1', 'reserved'],
    ['2001:db8::1', 'reserved'],
    // IPv4 carried inside IPv6 is judged by the IPv4 address.
    ['::ffff:10.0.0.1', 'private'],
    ['::ffff:a00:1', 'private'],
    ['::ffff:169.254.169.254', 'metadata'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:8.8.8.8', 'public'],
    ['64:ff9b::a00:1', 'private'],
    ['64:ff9b::808:808', 'public'],
    ['2002:a00:1::1', 'private'],
    ['::10.0.0.1', 'private'],
  ])('%s is %s', (address, kind) => {
    expect(classifyAddress(address)).toBe(kind);
  });

  test('anything that is not an address is treated as reserved, never as public', () => {
    expect(classifyAddress('not-an-address')).toBe('reserved');
    expect(classifyAddress('999.1.1.1')).toBe('reserved');
    expect(classifyAddress('1.2.3')).toBe('reserved');
    expect(classifyAddress('::g')).toBe('reserved');
    expect(classifyAddress('')).toBe('reserved');
  });
});

describe('classifyHostname', () => {
  test('literal addresses are classified directly, with or without brackets', () => {
    expect(classifyHostname('10.0.0.1')).toBe('private');
    expect(classifyHostname('169.254.169.254')).toBe('metadata');
    expect(classifyHostname('[::1]')).toBe('loopback');
    expect(classifyHostname('[fd00::1]')).toBe('unique-local');
    expect(classifyHostname('93.184.216.34')).toBe('public');
  });

  test('the URL parser has already normalised odd IPv4 spellings', () => {
    for (const spelling of [
      'http://2130706433/',
      'http://0x7f.1/',
      'http://017700000001/',
      'http://127.1/',
    ]) {
      expect(classifyHostname(new URL(spelling).hostname), spelling).toBe('loopback');
    }
    expect(classifyHostname(new URL('http://0xa9fea9fe/').hostname)).toBe('metadata');
    expect(classifyHostname(new URL('http://[::ffff:169.254.169.254]/').hostname)).toBe('metadata');
  });

  test('names that only exist inside a network are blocked without a lookup', () => {
    expect(classifyHostname('localhost')).toBe('loopback');
    expect(classifyHostname('LOCALHOST.')).toBe('loopback');
    expect(classifyHostname('app.localhost')).toBe('loopback');
    expect(classifyHostname('metadata.google.internal')).toBe('metadata');
    expect(classifyHostname('metadata')).toBe('metadata');
    expect(classifyHostname('instance-data')).toBe('metadata');
    expect(classifyHostname('jenkins.internal')).toBe('private');
    expect(classifyHostname('printer.local')).toBe('private');
    expect(classifyHostname('nas.home.arpa')).toBe('private');
    expect(classifyHostname('intranet')).toBe('private');
  });

  test('an ordinary name needs a lookup before it can be trusted', () => {
    expect(classifyHostname('example.com')).toBe('name');
    expect(classifyHostname('shop.example.co.uk')).toBe('name');
    expect(classifyHostname('localhost.example.com')).toBe('name');
  });
});

describe('helpers', () => {
  test('normaliseHost lower-cases, drops a trailing dot and strips brackets', () => {
    expect(normaliseHost('Example.COM.')).toBe('example.com');
    expect(normaliseHost('[::1]')).toBe('::1');
  });

  test('only localhost, 127.0.0.1 and ::1 count as "localhost"', () => {
    expect(isLocalhostName('localhost')).toBe(true);
    expect(isLocalhostName('127.0.0.1')).toBe(true);
    expect(isLocalhostName('[::1]')).toBe(true);
    expect(isLocalhostName('127.0.0.2')).toBe(false);
    expect(isLocalhostName('app.localhost')).toBe(false);
    expect(isLocalhostName('10.0.0.1')).toBe(false);
    expect(isLocalhostName('0.0.0.0')).toBe(false);
  });

  test('every kind has a description a person can read', () => {
    expect(describeKind('metadata')).toBe('a cloud metadata address');
    expect(describeKind('loopback')).toBe('a loopback address');
    expect(describeKind('private')).toBe('a private network address');
  });
});

describe('classifyAddress: only what is known to be public is public', () => {
  test.each([
    // Global unicast, the only space a public IPv6 address can be in.
    ['2606:4700:4700::1111', 'public'],
    ['2a00:1450:4001:81b::200e', 'public'],
    ['3ffe::1', 'public'],
    // Outside it, an address the table does not know is not public.
    ['0:1::1', 'reserved'],
    ['1::1', 'reserved'],
    ['100:0:0:1::1', 'reserved'],
    ['4000::1', 'reserved'],
    ['8000::1', 'reserved'],
    ['e000::1', 'reserved'],
    // Inside it, the ranges set aside for documentation and for protocols are not public either.
    ['3fff::1', 'reserved'],
    ['3fff:0fff:ffff::1', 'reserved'],
    ['2001:db8::1', 'reserved'],
    ['2001:20::1', 'reserved'],
    ['2001:2::1', 'reserved'],
    ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'reserved'],
  ])('%s is %s', (address, kind) => {
    expect(classifyAddress(address)).toBe(kind);
  });

  test.each([
    // IPv4-translated (::ffff:0:a.b.c.d): the form the old table let through.
    ['::ffff:0:169.254.169.254', 'metadata'],
    ['::ffff:0:10.0.0.1', 'private'],
    ['::ffff:0:127.0.0.1', 'loopback'],
    ['::ffff:0:8.8.8.8', 'public'],
    // IPv4-mapped.
    ['::ffff:169.254.169.254', 'metadata'],
    ['::ffff:192.168.1.1', 'private'],
    ['::ffff:8.8.8.8', 'public'],
    // IPv4-compatible, long deprecated: never public, and still named for what it points at.
    ['::169.254.169.254', 'metadata'],
    ['::10.0.0.1', 'private'],
    ['::8.8.8.8', 'reserved'],
    // NAT64, both the well-known prefix and the local-use one.
    ['64:ff9b::169.254.169.254', 'metadata'],
    ['64:ff9b::10.0.0.1', 'private'],
    ['64:ff9b::8.8.8.8', 'public'],
    ['64:ff9b:1::8.8.8.8', 'reserved'],
    // 6to4.
    ['2002:a9fe:a9fe::1', 'metadata'],
    ['2002:c0a8:0101::1', 'private'],
    ['2002:0808:0808::1', 'public'],
    // ISATAP: an IPv4 address in the last 32 bits, behind 0:5efe or 200:5efe.
    ['2a00:1450::5efe:10.0.0.1', 'private'],
    ['2a00:1450::200:5efe:169.254.169.254', 'metadata'],
    ['2a00:1450::5efe:8.8.8.8', 'public'],
  ])('%s carries an IPv4 address and is judged by it: %s', (address, kind) => {
    expect(classifyAddress(address)).toBe(kind);
  });

  test("the large clouds' metadata and platform addresses are all refused", () => {
    const addresses = [
      '169.254.169.254', // AWS, Google Cloud, Azure, Oracle Cloud, DigitalOcean, Hetzner, OpenStack: instance metadata
      '169.254.170.2', // AWS: container credentials
      '169.254.170.23', // AWS: EKS pod identity
      '169.254.169.123', // AWS: time service
      '169.254.169.253', // AWS: resolver
      '168.63.129.16', // Azure: platform services (wire server, health probes, DNS)
      '100.100.100.200', // Alibaba Cloud: instance metadata
      '169.254.0.23', // Tencent Cloud: instance metadata
      'fd00:ec2::254', // AWS: instance metadata over IPv6
      'fd00:ec2::23', // AWS: EKS pod identity over IPv6
      'fd20:ce::254', // Google Cloud: instance metadata over IPv6
    ];
    for (const address of addresses) expect(classifyAddress(address), address).not.toBe('public');
    for (const address of [
      '169.254.169.254',
      '169.254.170.2',
      '168.63.129.16',
      '100.100.100.200',
      'fd00:ec2::254',
      'fd20:ce::254',
    ]) {
      expect(classifyAddress(address), address).toBe('metadata');
    }
  });

  test('no way of writing an address makes a non-public one public', () => {
    const inner = [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.0.1',
      '169.254.169.254',
      '168.63.129.16',
      '100.64.0.1',
      '0.0.0.0',
    ];
    const forms = (v4: string): string[] => {
      const [a = 0, b = 0, c = 0, d = 0] = v4.split('.').map(Number);
      const hex = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
      return [
        `::ffff:${v4}`,
        `::ffff:${hex}`,
        `::ffff:0:${v4}`,
        `::ffff:0:${hex}`,
        `::${v4}`,
        `64:ff9b::${v4}`,
        `64:ff9b::${hex}`,
        `2002:${hex}::1`,
        `2a00::5efe:${v4}`,
        `2a00::200:5efe:${hex}`,
      ];
    };
    for (const v4 of inner) {
      for (const form of forms(v4)) expect(classifyAddress(form), form).not.toBe('public');
    }
  });
});
