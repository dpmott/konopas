KonOpas
=======

A mobile-friendly guide for conventions, with all sorts of spiffy features.

**[KonOpas][KO-repo]** is free, open-source software distributed under the terms of the
[ISC license](./LICENSE).


## Description

[KonOpas][KO-repo] is a front end for the programme of a convention, conference or any
other single- or multi-track event. It's written in JavaScript, and it works in
practically all modern browsers, including those on mobile phones. It can use
HTML5 caching to make itself available even without a live net connection, and
it remembers your item selections across sessions.

The hosting requirements for KonOpas are minimal, as all the processing is done
by the browser; all the files are served statically. Some back-end scripting may
be required if you require live updates of the programme during the event.

Built and tested for a growing number of large and small conventions and
conferences, KonOpas is about as easy to use as possible. With automatic filter
rule generation from your data, KonOpas can be set up for your event by just
adding your name and logo to an HTML file, along with pointers to your
programme and participant data.

The open-source KonOpas client can also talk with a dedicated KonOpas server.
The server enables item sync across different browsers, devices and calendar
apps; item-specific voting and commenting; and allows the event organisers to
track which items were the most popular. To enable server access for your event,
please get in touch with us at info@konopas.org.

For a working example, try the [bundled sample guide](#try-the-sample-guide).


## Getting Started

As KonOpas is a front end for your event's programme, you'll need to actually
manage your programme with a different tool. So far we've got built-in
integration with at least [Conference Planner]/[Grenadine] and [Zambia], with
more to come. To use Google Sheets, the [Node.js generator](#nodejs-utilities)
converts spreadsheet data to the same format as the bundled
[sample programme](sample/program.js) and [sample participants](sample/people.js).

[Conference Planner]: http://sourceforge.net/projects/conferenceplan/
[Grenadine]: http://events.grenadine.co/
[Zambia]: http://sourceforge.net/projects/zambia/


To get started, you should download the [latest release of KonOpas][KO-latest],
which includes the compiled & minified Javascript and CSS files. Alternatively,
if you clone the [repository][KO-repo], you'll have a much easier time of
making changes to the skin or hacking the Javascript source, but you'll need to
compile the code yourself---instructions for that are in the following section.

[KO-latest]: https://github.com/dpmott/konopas/releases/latest
[KO-repo]: https://github.com/dpmott/konopas

### Try the sample guide

After running `make all` or unpacking a release ZIP that includes the sample
data, open `dist/index.html` in a browser. The guide loads the bundled
[sample programme](sample/program.js) and [sample participants](sample/people.js)
from `dist/sample/`. You can try search, open participant bios, and star events
without a spreadsheet, sign-in, or external data service.

### Use your own data

Deploy the contents of `dist/` on your web server. Put your own `program.js`
and `people.js` in `dist/data/`, then change the two data script tags near the
bottom of `dist/index.html` to:

```html
<script src="data/program.js"></script>
<script src="data/people.js"></script>
```

Keep the data scripts before the KonOpas script. If you rebuild from source,
make these HTML edits in the source `index.html` instead. For the spreadsheet
generator, either copy its output
into `dist/data/` or configure its output paths to point there. The paths in
the HTML are relative to the guide page; the generator's paths are relative to
its config file.

By default, guides on the same origin keep starred events and view settings
separate by URL path. For example, `/event-a/` and `/event-b/` are separate
guides, while `/event-a/` and `/event-a/index.html` share the same data. To
reuse a path for a different event, or keep selections when moving a guide,
set a distinct, stable `id` for that event. Existing explicit IDs still use
their original storage, and server sync requires an explicit `id`.
If the browser blocks access to local storage, starred events can still survive
a reload in the same tab using session storage. If neither is accessible, stars
last only until the page is reloaded or closed.

For participant photos, use `links.img` (or the legacy `links.photo`) with an
HTTP(S) URL or a path such as `images/alex.jpg`. Relative paths are based on
the guide page, not the location of `people.js`. To preview before publishing,
place the photo in `images/` beside `index.html` and serve the guide directory
over local HTTP (for example, with `http-server`). Keep that same directory
layout when publishing; the build and spreadsheet generator don't copy photos.

To start customizing KonOpas for your event, edit the HTML file by replacing
stand-in phrases like `KonOpas Sample Guide` and `CONVENTION` as appropriate.
The `title` and `title-small` images are the logo that's displayed at the top of
the page; there are two as you may wish to use a different graphic for the wide
and narrow-aspect layouts. Near the bottom of the file you'll find the KonOpas
instantiation, with optional [customizations][KO-cfg].

For more in-depth changes such as changes to the color scheme or fonts, you'll
need to edit the `skin/*.less` files and recompile them into CSS. See the
[translation guide](https://github.com/dpmott/konopas/blob/master/src/i18n/README.md)
to customize the interface language.

Support for the HTML5 [cache manifest] is deprecated, and use of it has been removed from KonOpas.
A Javascript interval timer is used to fetch the last-updated attribute of a single file (still
named `konopas.appcache`), and that timestamp is used to determine if the app should be reloaded.
This functionality is enabled by uncommenting the html tag attribute `data-last-updated`.
To test changes to the refresh logic locally, consider installing a Node.js webserver via
 `npm install http-server -g` and then simply running `http-server` in the same directory as `index.html`.

## Compilation & Dependencies

For most use cases, KonOpas should be usable directly. However, if you'd like to
change things such as the interface language, or if you'd like to just poke
under the hood in general, you'll need to recompile it.

For **styling**, KonOpas uses [LESS], which requires compilation into CSS if
modified. This should make it easier for you to tune the default skin to match
your needs. [`skin/main.less`](skin/main.less) is the place where the
colourscheme is set.

For **internationalization**, we use [MessageFormat 2.x][messageformat.js] to
compile the existing [ICU MessageFormat] translations. Localizations include
English, Finnish, and Swedish.

[LESS]: http://lesscss.org/
[messageformat.js]: https://www.npmjs.com/package/messageformat/v/2.3.0
[ICU MessageFormat]: http://userguide.icu-project.org/formatparse/messages

### make

To compile KonOpas, use Node.js 18 or newer, [npm], GNU Make, and a POSIX shell
with standard Unix tools. From that shell:

```sh
git clone https://github.com/dpmott/konopas.git
cd konopas
npm ci
make all
```

`make all` builds the browser-ready KonOpas in `dist/`. After building, use
`make precache` to gzip some of the output files if your web server is configured
to serve precompressed assets. If you've [Watchman]
installed, `make watch` will start it with triggers for automatically updating
the JS & CSS files during development.

To change the default (English) locale of KonOpas, use the `LC` variable:
```
LC=en,fi make all
```
Once set, the same locale will be used until reset as above or by `make clean`.

[npm]: https://www.npmjs.com/
[Watchman]: https://github.com/facebook/watchman

### Node.js utilities

Use Node.js 18 or newer and npm 7.0.2 or newer. Install dependencies with `npm ci --prefix util2`. For spreadsheet generation, copy `util2/config.example.json` to `util2/config.json`, set each `key` to the spreadsheet ID and each `gid` to the numeric tab ID, and create the configured output directories. Output paths in the JSON are relative to the config file. The first row of each tab is used as the column headers.

By default, the command-line generator downloads CSV anonymously. The source spreadsheet must allow anonymous downloads; no Google sign-in or OAuth client configuration is needed.

Run these examples from the repository root:

```sh
node util2/generateData.js --config util2/config.json --app-cache konopas.appcache
node util2/pocketSchedule.js --program data/program.js --output pocketSchedule.html
```

`--app-cache` is optional. The pocket schedule also accepts `--locations` to set room order and `--exclude` to omit rooms. Paths passed on the command line are relative to the working directory.

Pass `--settings path/to/pocketSchedule.json` to load those room settings from a JSON object with optional `locations` and `exclude` arrays. Explicit CLI room arguments override the corresponding settings. A hosted publisher can import `parsePocketScheduleSettings` and `renderPocketSchedule` from `konopas-tools/pocketSchedule.js` to render HTML from the same settings and program records without writing a file.

The legacy `node util2/index.js` entry point accepts the same arguments, including the optional OAuth flag. Without the flag it also downloads CSV anonymously.

To generate locally from a private sheet, opt in with `--google-oauth-client`:

```sh
node util2/generateData.js --config util2/config.json --google-oauth-client path/to/google-desktop.json
```

In the Google Cloud project, enable the **Google Sheets API** and **Google Picker API**. Configure branding and audience in **Google Auth Platform**, and add operators as test users if the app is External and in Testing. Under **Clients**, create a **Desktop app** OAuth client and download its JSON. Keep that file outside Git.

On first use, the CLI opens your browser to choose a Google account, sign in, and select all configured spreadsheets. Your account must already be able to read them. The CLI requests the `drive.file` scope, which limits access to files authorized for the app. If Google returns a refresh token, KonOpas caches it per OAuth client under `%LOCALAPPDATA%\konopas` on Windows, `~/Library/Application Support/konopas` on macOS, or `$XDG_CONFIG_HOME/konopas` (default `~/.config/konopas`) on Linux. Later runs with the flag normally reuse that authorization, but the CLI may prompt again if it expires or no longer grants access to a configured file. It never falls back to CSV in OAuth mode. To switch accounts, remove the `google-token-*.json` file from that folder and run the command again.

Hosted publishers can import `generateData` from `konopas-tools/generateData.js` and await `generateData(config, { source: 'sheets', accessToken })` with a Google user access token authorized for the requested sheets. To use anonymous CSV programmatically, pass `{ source: 'csv' }`. Both modes return an array of `{ name, path, content }` file descriptors without writing them. `name` includes the `.js` extension, and `path` is copied from the config entry. The caller handles authentication, publish authorization, and writing the files.

Run the utility tests from the repository root with `npm test --prefix util2`.

Other projects can install the versioned `konopas-tools` tarball from the matching [GitHub release](https://github.com/dpmott/konopas/releases), pin its exact URL in their npm dependencies, and invoke `konopas-generate-data`, `konopas-pocket-schedule`, `konopas-check-data`, and `konopas-create-sheet` from npm scripts. Event settings stay in the consuming project.

### Data integrity checks

Check existing guide files without generating anything:

```sh
node util2/validateGuideData.js --program data/program.js --people data/people.js
```

In an installed tools package, use `konopas-check-data`. It accepts a JSON array
or the JSON-backed assignment written by the generator; it does not execute
JavaScript from these files. `--people` is optional, but both datasets are
needed to check links between events and participants. Data errors make the
standalone command exit nonzero; warnings and schedule conflicts do not.

To check during generation, add `--check` to `konopas-generate-data` or
`konopas-pocket-schedule`. The former also checks spreadsheet headers and can
identify the tab and row for a finding. The pocket schedule can optionally
take `--people path/to/people.js`. Both commands still generate their normal
outputs when validation reports errors. Blank IDs deliberately exclude rows;
the checker does not treat them as missing data. Normal generator errors such
as an unreadable input or unwritable output still apply. Collision checking
covers the full timed programme, regardless of pocket schedule room exclusions.

Without explicit bounds, checks report the raw timed span and a conservative
estimate of the convention window. Isolated dates and unusually large gaps
at the edges can exclude individual events from the estimate, not from either
output. When the evidence is sparse or ambiguous, the checker does not trim
the span. To use a known window instead, pass both
`--convention-start 2027-11-19T09:00` and `--convention-end 2027-11-21T18:00`.
Bounds use convention-local time and imply checks on the generators. Events
that start at or after closing time, finish after it, or start before opening
are flagged, not removed.

Hosted tools can call `checkData({ program, people }, { conventionStart,
conventionEnd })` from `konopas-tools/validateGuideData.js` for structured findings.
To check spreadsheet data without fetching it twice, pass an `onCheck(report)`
callback and optional `conventionStart` and `conventionEnd` to `generateData`.
Its file descriptors are unchanged.

The [StarbaseIndy CloudFormation publisher](https://github.com/StarbaseIndy/StarbaseIndy/tree/master/CloudFormation)
currently runs `getScheduleReport(program)` after generation. When it upgrades
to a release with data checks, use `onCheck` in the same Sheets call and
display that report in place of the old one. Keep findings advisory and show
them even when no publication commit is needed.

### Create a Google Sheets workbook

```sh
konopas-create-sheet --title "ExampleCon Program Guide" --output util2/config.json --google-oauth-client path/to/google-desktop.json
```

In a source checkout, use `node util2/create-sheet.js` with the same arguments. The Sheets API must be enabled in the Google Cloud project. The command uses the same Desktop client and token cache as private-sheet generation, but skips Picker because there is no existing workbook to select. It creates a new workbook in the signed-in user's My Drive root without changing sharing.

`--output` selects the [bundled program-guide template](./util2/program-guide-sheet.json) and writes a KonOpas config. The template includes preconfigured rows for 1,000 events and 200 participants, with up to 25 event links per person, dropdowns, duplicate-name highlighting, and protections. It freezes the `id` columns, shades calculated columns, and sets column widths. The output directory must already exist, and the command will not overwrite a config.

For a different workbook, use `--template` instead of `--output`:

```sh
konopas-create-sheet --title "Volunteer Roster" --template roster.json --google-oauth-client path/to/google-desktop.json
```

The template file is a small envelope around native Google Sheets API payloads:

```json
{
  "version": 1,
  "spreadsheet": {
    "sheets": [{ "properties": { "sheetId": 10, "title": "Volunteers" } }]
  },
  "requests": []
}
```

`spreadsheet` is the [create request body](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/create). Give each tab an explicit, unique numeric `sheetId` so setup requests can reference it. `requests` is the [batchUpdate request array](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate) for formulas, formatting, protections, and other setup; use `[]` if none is needed. The CLI checks the template structure locally; Google validates the contents of the requests. Only use templates you trust. This mode prints JSON with `url`, `spreadsheetId`, and `tabs` (each with `title` and `sheetId`), and does not write a config.

Both modes require `--title`, which overrides any title in the template. Pass `--time-zone` with an IANA zone to override the template's time zone or Google's default. If creation cannot be confirmed, check My Drive before retrying.

A hosted tool can import `createSheet({ template, title, accessToken, timeZone })` or `createProgramGuideSheet({ title, accessToken, timeZone })` from `konopas-tools/create-sheet.js`. The generic function returns the workbook and tab identifiers described above; the program-guide function returns `{ url, config }`. Neither writes local files, and `timeZone` is optional.

### Intentional room overlaps

The pocket-schedule CLI prints the following guidance when it detects a room overlap. Hosted publishers can use `getScheduleReport(program)` from `konopas-tools/scheduleConflicts.js` to check for conflicts without writing pocket-schedule HTML. Room exclusions apply only to the pocket-schedule HTML: room overlaps and participant double-bookings are still reported for the full program.

The pocket schedule groups events by their **first location** (the value in the program sheet's `loc.0` column). To show activities that intentionally run at the same time in one physical room, choose the layout that best describes the space:

- **Separate areas:** Use distinct location values such as `Room.a` and `Room.b` in `loc.0`. They appear in separate pocket-schedule columns, so the CLI does not report a room overlap between them. The dots are just part of the names; the script doesn't treat them as a hierarchy. Participant double-bookings can still be reported across both areas.
- **One shared program:** Add an umbrella event such as **Open Gaming: Tabletop and Miniatures** with the same first location as the activities. Start it before the first activity and set its duration to cover the last activity's end. The pocket schedule nests the activity titles under the umbrella event, but the CLI still reports the room overlaps. Put the nature of the programming in the umbrella event's description for the online guide, and use a descriptive title for the pocket schedule, which doesn't print event descriptions.

### Release

Set the release date in the changelog and make sure its version matches `util2/package.json` and `util2/package-lock.json`. Commit all release changes on `master` and start with a clean working tree. From the repository root in PowerShell, create a new annotated tag at the release commit and push `master` and the tag together:

```powershell
$version = node -p "require('./util2/package.json').version"
if ($LASTEXITCODE -ne 0) { throw "Could not read the release version." }
$tag = "v$version"
git --no-pager tag -a $tag -m "Release $version" refs/heads/master
if ($LASTEXITCODE -ne 0) { throw "Could not create release tag $tag." }
git --no-pager push --atomic origin refs/heads/master:refs/heads/master "refs/tags/${tag}:refs/tags/${tag}"
if ($LASTEXITCODE -ne 0) { throw "Atomic push failed. Do not build or package the release." }
```

The atomic push publishes both refs or neither. If it fails, resolve the issue and retry the atomic push; do not push the branch and tag separately or move an existing release tag. Only after the push succeeds, build `dist` with `make all` from a clean checkout of the published tag. Then, from that checkout's root in PowerShell, create a fresh ZIP and pack the tools for npm consumers:

```powershell
$version = node -p "require('./util2/package.json').version"
$zip = "konopas-$version.zip"
if (Test-Path -LiteralPath $zip) { throw "Remove or move $zip before creating a release ZIP." }
& "C:\Program Files\7-Zip\7z.exe" a $zip CHANGELOG.md LICENSE README.md "dist\*" `
  "util2\LICENSE" "util2\config.example.json" "util2\create-sheet.js" `
  "util2\generateData.js" "util2\google-desktop.js" "util2\index.js" "util2\package.json" "util2\package-lock.json" `
  "util2\pocketSchedule.js" "util2\program-guide-sheet.json" "util2\scheduleConflicts.js" "util2\scheduleWindow.js" `
  "util2\validateGuideData.js"
if ($LASTEXITCODE -ne 0) { throw "Could not create $zip." }
npm pack .\util2
if ($LASTEXITCODE -ne 0) { throw "Could not pack konopas-tools." }
```

Check the ZIP and npm tarball before publishing. Neither archive should contain a year-specific config, OAuth client JSON, or cached token. Create the [GitHub release](https://github.com/dpmott/konopas/releases) for the published tag and attach both `konopas-<version>.zip` and `konopas-tools-<version>.tgz`.


## Discussion

We have a public [mailing list][KO-list] that you're welcome to join, or just
follow online.

[KO-list]: https://groups.google.com/d/forum/konopas-dev

