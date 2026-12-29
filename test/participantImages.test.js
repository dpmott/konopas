'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const warnings = [];
const context = { KonOpas: {}, window: { console }, console: { warn: msg => warnings.push(msg) } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'util.js'), 'utf8'), context);
const { clean_links: cleanLinks } = context.KonOpas;

test('participant image aliases preserve relative paths and prefer links.img', () => {
  assert.equal(cleanLinks({ links: { img: ' images/alex.jpg ', photo: 'old.jpg' } }).img.tgt, 'images/alex.jpg');
  assert.equal(cleanLinks({ links: { photo: './images/alex.jpg' } }).img.tgt, './images/alex.jpg');
});

test('absolute images, www shorthand, and Twitter links still work', () => {
  const links = cleanLinks({ links: { img: 'https://example.org/alex.jpg', twitter: '@alex' } });
  assert.equal(links.img.tgt, 'https://example.org/alex.jpg');
  assert.equal(links.Twitter.tgt, 'https://www.twitter.com/alex');
  assert.equal(cleanLinks({ links: { photo: 'www.example.org/alex.jpg' } }).img.tgt, 'http://www.example.org/alex.jpg');
});

test('unsupported image URLs are dropped without dropping other links', () => {
  for (const img of ['ftp://example.org/alex.jpg', '//example.org/alex.jpg', 'images\\alex.jpg']) {
    const links = cleanLinks({ links: { img, url: 'https://example.org' } });
    assert.equal(links.img, undefined);
    assert.equal(links.URL.tgt, 'https://example.org');
  }
  assert.equal(warnings.length, 3);
});
