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
    ['::10.0.0.1', 'reserved'],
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
