'use strict';

const fs = require('fs');
const path = require('path');
const MessageFormat = require('messageformat');

const [, , locales, output] = process.argv;
const messages = {};
for (const locale of locales.split(',')) {
  messages[locale] = JSON.parse(fs.readFileSync(path.join(__dirname, `${locale}.json`), 'utf8'));
}
const compiled = new MessageFormat(Object.keys(messages)).compile(messages);
fs.writeFileSync(output, compiled.toString('i18n'));
