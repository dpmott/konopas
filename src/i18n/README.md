For Translators:
================

KonOpas compiles ICU MessageFormat strings from the locale JSON files in this
directory. Use [en.json](./en.json) as a starting point and preserve the message
keys and argument names while translating the text.

Follow the [build instructions](../../README.md#make), then run
`LC=en,fi,sv make all` from the repository root to include the three bundled
locales. To include a new translation, add its locale code to `LC`. The build
compiles the selected JSON files into `tmp/i18n.js` and includes the result in
the browser bundle. Do not edit the generated file.

You are most welcome to contribute your localizations to the project, either by
adding a GitHub pull request for the .json file or by e-mailing it to:
info@konopas.org
