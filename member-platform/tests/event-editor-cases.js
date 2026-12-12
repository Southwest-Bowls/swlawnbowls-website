// Cases shared by the database test (member-platform/tests/event-editor-rls.test.js) and the browser-code test
// (tests/event-editor-logic.test.js). Each is [fields, allowed?] and both checks must give the same answer.
// Made-up values only.
'use strict';
const URLS_OK = ['https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/preview', 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/preview',
  'https://www.swlawnbowls.org/s/Flyer-2027.pdf', 'https://swlawnbowls.org/s/Flyer.pdf', 'https://swlawnbowls-website.vercel.app/pdfs/x/flyer.pdf',
  'https://static1.squarespace.com/static/abc/t/def/1/Flyer+2027.pdf'];
const URLS_BAD = ['javascript:alert(1)', 'https://evil.example.com/a.pdf', 'https://www.swlawnbowls.org.evil.com/a.pdf',
  'https://drive.google.com/', 'https://www.swlawnbowls.org/s/a b.pdf', 'https://www.swlawnbowls.org/s/a"onload="x', 'https://www.swlawnbowls.org/s/<b>.pdf',
  'https://user@www.swlawnbowls.org/s/a.pdf', 'ftp://www.swlawnbowls.org/a.pdf', '//www.swlawnbowls.org/a.pdf', '/pdfs/local.pdf', 'https://www.swlawnbowls.org/' + 'a'.repeat(490)];
const CASES = [
  [{ fee: '$60/team' }, true], [{ fee: '' }, true], [{ fee: 'x'.repeat(120) }, true], [{ fee: 'x'.repeat(121) }, false],
  [{ title: 'abc' }, true], [{ title: 'ab' }, false], [{ title: 'x'.repeat(120) }, true], [{ title: 'x'.repeat(121) }, false], [{ title: '' }, false],
  [{ title: '<b>Hi</b> there' }, false], [{ fee: 'a > b' }, false],   [{ subtitle: 'x'.repeat(160) }, true], [{ subtitle: 'x'.repeat(161) }, false],
  [{ date: 'Saturday, May 1, 2027' }, true], [{ time: '8:00 AM' }, true], [{ deadline: 'Entry deadline: April 20, 2027' }, true],
  [{ formatDetails: 'x'.repeat(600) }, true], [{ formatDetails: 'x'.repeat(601) }, false],
  [{ alert: 'x'.repeat(300) }, true], [{ alert: 'x'.repeat(301) }, false], [{ alertLabel: 'x'.repeat(40) }, true], [{ alertLabel: 'x'.repeat(41) }, false],
  [{ format: 'triples' }, true], [{ format: '' }, true], [{ format: 'curling' }, false], [{ format: 3 }, false],
  [{ entriesStatus: 'open' }, true], [{ entriesStatus: 'closed' }, true], [{ entriesStatus: 'auto' }, true], [{ entriesStatus: 'maybe' }, false], [{ entriesStatus: true }, false],
  [{ fee: 5 }, false], [{ fee: null }, false], [{ fee: ['a'] }, false], [{ fee: { a: 1 } }, false],
  [{ status: 'cancelled' }, false], [{ paypal: { system: 'embed', html: '<form>' } }, false], [{ id: 'other' }, false], [{ entries: { pubUrl: 'https://docs.google.com/x' } }, false],
  [{ liveScoring: {} }, false], [{ cops: {} }, false], [{ registrationUrl: 'https://evil.example.com' }, false], [{ hidden: true }, false], [{ __proto__x: 1 }, false],
  [{ contact: { name: 'Anne Nunes', phone: '714-267-0767', email: 'anne@example.test', mailTo: '1 Test St, Testville, CA 90000', payableTo: 'SWD of Bowls USA' } }, true],
  [{ contact: { email: 'not-an-email' } }, false], [{ contact: { email: 'a b@example.test' } }, false], [{ contact: { email: '' } }, true], [{ contact: { phone: 'call me' } }, false],
  [{ contact: { phone: '(714) 267-0767 x5' } }, true], [{ contact: { website: 'x' } }, false], [{ contact: 'Anne' }, false], [{ contact: { name: 'x'.repeat(81) } }, false],
  [{ contact: { name: '<i>Anne</i>' } }, false], [{ contact: { mailTo: 'x'.repeat(200) } }, true], [{ contact: { mailTo: 'x'.repeat(201) } }, false],
  [{ club: { name: 'Test LBC', address: '1 Test St', phone: '555-0100', mapUrl: 'https://www.google.com/maps/search/?api=1&query=Test+LBC' } }, true],
  [{ club: { mapUrl: 'https://evil.example.com/maps' } }, false], [{ club: { mapUrl: 'http://www.google.com/maps/x' } }, false], [{ club: { mapUrl: '' } }, true],
  [{ club: { logo: 'x' } }, false], [{ club: { name: 'x'.repeat(101) } }, false], [{ club: [] }, false],
  [{ rules: ['One rule.', 'Another rule.'] }, true], [{ rules: [] }, true], [{ rules: ['x'.repeat(400)] }, true], [{ rules: ['x'.repeat(401)] }, false],
  [{ rules: Array.from({ length: 40 }, (_, i) => 'Rule ' + i) }, true], [{ rules: Array.from({ length: 41 }, (_, i) => 'Rule ' + i) }, false],
  [{ rules: ['<script>alert(1)</script>'] }, false], [{ rules: [5] }, false], [{ rules: 'one rule' }, false], 
  [{ schedule: ['8:00 AM - Check-in'] }, true], [{ schedule: ['x'.repeat(200)] }, true], [{ schedule: ['x'.repeat(201)] }, false],
  [{ schedule: Array.from({ length: 30 }, (_, i) => 'Item ' + i) }, true], [{ schedule: Array.from({ length: 31 }, (_, i) => 'Item ' + i) }, false],
  ...URLS_OK.map((u) => [{ flyerUrl: u }, true]), ...URLS_BAD.map((u) => [{ flyerUrl: u }, false]), [{ flyerUrl: '' }, true], [{ flyerUrl: 5 }, false]
];
// Values the browser tidies before saving (spaces folded, trimmed). The database refuses them raw, because it only accepts tidy values.
const TIDY = [{ fee: 'tab\there' }, { fee: 'line\nbreak' }, { fee: ' padded ' }, { title: '  Two   spaces  here ' }, { rules: ['One', '', '  '] }, { flyerUrl: 'http://www.swlawnbowls.org/s/a.pdf' }];
module.exports = { CASES, TIDY, URLS_OK, URLS_BAD };
