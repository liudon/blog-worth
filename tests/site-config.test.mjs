import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SPONSOR_CONTACT,
  buildPublicConfig,
  normalizeSponsorUrl,
  parseExampleBlogs,
  parseSponsorContact,
  parseSponsors,
} from '../functions/_lib/site-config.js';

test('buildPublicConfig returns empty sponsors and default sponsor contact when env is empty', () => {
  const cfg = buildPublicConfig({});
  assert.deepEqual(cfg.sponsors, []);
  assert.deepEqual(cfg.sponsorContact, DEFAULT_SPONSOR_CONTACT);
});

test('SPONSOR_CONTACT parses custom contact info and strips unsafe url schemes', () => {
  const cfg = buildPublicConfig({
    SPONSOR_CONTACT: JSON.stringify({
      title: '赞助联系',
      description: '欢迎合作',
      email: 'hi@liudon.com',
      wechat: 'liudon_wx',
      url: 'https://liudon.com/about/#contact',
    }),
  });
  assert.deepEqual(cfg.sponsorContact, {
    title: '赞助联系',
    description: '欢迎合作',
    email: 'hi@liudon.com',
    wechat: 'liudon_wx',
    url: 'https://liudon.com/about/#contact',
  });

  const unsafe = parseSponsorContact(JSON.stringify({ url: 'javascript:alert(1)', email: 'a@b.com' }));
  assert.equal(unsafe.url, '');
  assert.equal(unsafe.email, 'a@b.com');
});

test('parseSponsors preserves hash URLs, rejects unsafe schemes, and caps at 3 items', () => {
  const raw = JSON.stringify([
    {
      logo: '/favicon.svg',
      title: 'Sponsor 1',
      description: 'First slot',
      url: 'https://a.example.com/go?ref=bw#top',
    },
    {
      logo: 'javascript:alert(1)',
      title: 'Sponsor 2',
      description: 'Unsafe urls fallback',
      url: 'javascript:alert(2)',
    },
    { title: 'Sponsor 3', url: 'c.example.com' },
    { title: 'Sponsor 4', url: 'https://d.example.com' },
  ]);
  const list = parseSponsors(raw);
  assert.equal(list.length, 3);
  assert.deepEqual(list[0], {
    logo: '/favicon.svg',
    title: 'Sponsor 1',
    description: 'First slot',
    url: 'https://a.example.com/go?ref=bw#top',
  });
  assert.deepEqual(list[1], {
    logo: '',
    title: 'Sponsor 2',
    description: 'Unsafe urls fallback',
    url: '',
  });
  assert.equal(list[2].url, 'https://c.example.com/');
  assert.equal(normalizeSponsorUrl('data:text/html,hi', ''), '');
});

test('parseExampleBlogs supports custom labels, empty opt-out, and blocked filtering', () => {
  assert.equal(parseExampleBlogs(undefined).length, 0);
  assert.equal(parseExampleBlogs('').length, 0);
  assert.deepEqual(parseExampleBlogs('流动|liudon.com, laozhang.org'), [
    { blog: 'liudon.com', host: 'liudon.com', label: '流动' },
    { blog: 'laozhang.org', host: 'laozhang.org', label: '' },
  ]);

  const cfg = buildPublicConfig({
    EXAMPLE_BLOGS: 'liudon.com, blocked.test, laozhang.org',
    BLOCKED_BLOGS: 'blocked.test',
  });
  assert.equal(cfg.examples.length, 2);
  assert.equal(cfg.examples[1].host, 'laozhang.org');
});
